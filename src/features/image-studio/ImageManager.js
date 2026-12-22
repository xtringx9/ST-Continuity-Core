// src/features/nai-preset-switcher/ImageManager.js
// 图片管理：把智绘姬三类图片（文内生图 / 角色预设 / 服装预设）按来源分组展示，
// 支持点击放大预览。不做删除（后续再做）。
//
// 数据来源（均直接读 extension_settings["st-chatu8"]，本插件已 import 同一对象）：
//  1. 文内生图  → jiuguanStorage[md5(提示词)].images[]（path/uuid）
//  2. 角色预设  → characterPresets[name].photoImageIds[] → configImageStorage[id].path
//  3. 服装预设  → outfitPresets[name].photoImageIds[]    → configImageStorage[id].path
//
// 图片渲染：服务端 path 用 fetch(getRequestHeaders) 取 blob → objectURL（与智绘姬 getItemImg 一致，
// 避免 <img> 直接带 path 因缺 token 鉴权而 403）。

import { extension_settings } from '../../../../../../extensions.js';
import { getRequestHeaders, saveSettings } from '../../../../../../../script.js';
import { errorLog } from '../../utils/logger.js';
import externalChatStore from '../../singleton/externalChatStore.js';
import { initSortControl } from './SortControl.js';
import { setDupContext, setDeleteDoc, deleteImageItem, deleteImageItems, isDeleteReady } from './ImageDelete.js';
import configManager from '../../singleton/configManager.js';
import { showToast } from '../../shared/Toast.js';
import { scanCurrentChat, getChatScanForCurrentChat, getAllChatScans, setChatScanDoc } from './ChatScan.js';
import { getMediaSource, MEDIA_SOURCE_EVENT } from './mediaSourceState.js';
import {
    normalizeMediaPath,
    collectChatCcoreImages,
    collectCharacterAvatarAssets,
    collectOutfitPreviewAssets,
    collectOutfitTryOnAssets,
    collectPresetPreviewAssets,
} from '../../services/image/ccoreMediaCore.js';
import {
    IMAGE_FAVORITES_CHANGED_EVENT,
    isCcoreImageFavorited,
    toggleCcoreImageFavorite,
} from '../../services/image/imageFavoriteBridge.js';
import { toFetchUrl, IMAGE_FOLDERS, listImages, deleteImage } from '../../shared/imageBridge.js';
import { computeOrphanDiskImages, expandAllIndexedImageRefs, getImageIndexRefs } from '../../services/image/imageIndexCore.js';
import { IMAGE_INDEX_UPDATED_EVENT, ready as imageIndexReady, getImageIndex, countOtherIndexedRefs, syncCurrentOpenChatToImageIndex, saveImageIndexNow, getArchivedImages, removeArchivedImages, recordArchivedImage, recordIndexedImage, setIndexedImageAssetMeta } from '../../singleton/imageIndexStore.js';
import { switchSlotActiveImage, appendImageToSlot, updateSlotInPlan } from '../../services/image/imagePlanStore.js';
import { deleteSlotSingleImage } from '../../services/image/slotImageService.js';
import { switchExtraSlotActiveImage, appendImageToExtraSlot } from '../../services/image/extraImageStore.js';
import { deleteExtraSlotSingleImage } from '../../services/image/extraImageService.js';
import { ready as charStoreReady, getImageCharacterStore, mutateImageCharacterStore, saveImageCharacterStoreNow } from '../../singleton/imageCharacterStore.js';
import { ready as outfitStoreReady, getImageOutfitStore, mutateImageOutfitStore, saveImageOutfitStoreNow } from '../../singleton/imageOutfitStore.js';
import { ready as promptLibReady, getPromptLibrary } from '../../singleton/promptLibraryStore.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { getAvatarThumbUrl } from '../../shared/characterBridge.js';
import { listRealCharacters } from '../../core/foreignChatData.js';
import { saveChatConditional } from '../../../../../../../script.js';
import { renderInlineImagesForMessage } from '../../core/context-ui/inlineImageRenderer.js';
import { openImageTransformDialog } from '../../shared/ImageTransformDialog.js';
import { ensureUnifiedLightboxCss, supportsHoverFine } from '../../shared/imageLightboxUtils.js';
import { resolvePresetDisplayLabel, resolveImageEffectivePresetId } from '../../services/image/presetResolver.js';

const CHATU8 = 'st-chatu8';

let doc = null;
let currentCat = 'chat';       // chat | character | outfit
// chat 可叠加维度：prompt(按提示词) | preset(按预设 yushe) | character(按角色→楼层→提示词)
// 全部可叠加（用户拍板与角色/服装一致）；localStorage 持久化。空=全部按排序铺开（不分组）。
let chatGroupDims = new Set();
const CHAT_DIMS_KEY = 'st_continuity_nai_chat_dims';
function loadChatGroupDims() {
    try {
        const saved = JSON.parse(localStorage.getItem(CHAT_DIMS_KEY) || '[]');
        chatGroupDims = new Set(Array.isArray(saved) ? saved.filter(d => d === 'prompt' || d === 'preset' || d === 'character') : []);
    } catch (e) { chatGroupDims = new Set(); }
}
function persistChatGroupDims() {
    try { localStorage.setItem(CHAT_DIMS_KEY, JSON.stringify([...chatGroupDims])); } catch (e) { /* 忽略 */ }
}
loadChatGroupDims();
// 「只看当前选中」：仅文生图+按提示词维度激活时有意义；localStorage 持久化
let chatOnlyCurrent = false;
const ONLY_CURRENT_KEY = 'st_continuity_nai_only_current';
function loadChatOnlyCurrent() {
    try { chatOnlyCurrent = localStorage.getItem(ONLY_CURRENT_KEY) === '1'; } catch (e) { chatOnlyCurrent = false; }
}
function persistChatOnlyCurrent() {
    try { localStorage.setItem(ONLY_CURRENT_KEY, chatOnlyCurrent ? '1' : '0'); } catch (e) { /* 忽略 */ }
}
loadChatOnlyCurrent();
// 聊天扫描结果缓存（全部已扫描聊天，聊天外可见）：
//   storageKey(=md5) → [{ chatId, chatName, characterName, floors:[] }]
// 同一提示词可能出现在多个聊天/角色（同一 md5 跨聊天），聚合为数组，图片按数组逐份归属。
// 角色名为记录层字段（getAllChatScans 扁平化自 characters 结构，天然顶层）。
let chatScanByKey = new Map();
let chatScanChatId = '';
let chatScanChatsCount = 0;
function reloadChatScan() {
    const currentScan = getChatScanForCurrentChat();
    chatScanChatId = currentScan.chatId || '';
    const allScans = getAllChatScans();
    chatScanChatsCount = allScans.length;
    chatScanByKey = new Map();
    allScans.forEach(scan => {
        const chatId = scan.chatId || '';
        const chatName = scan.name || chatId;
        const characterName = scan.characterName || '未知角色';
        (scan.map || []).forEach(m => {
            if (!m.storageKey) return;
            // floors 兼容数字数组与 [{floor,pos}] 对象数组 → 取 floor 数字
            const floors = Array.isArray(m.floors)
                ? m.floors.map(f => (f && typeof f === 'object' && typeof f.floor === 'number') ? f.floor : Number(f))
                    .filter(n => !isNaN(n))
                : [];
            if (!chatScanByKey.has(m.storageKey)) chatScanByKey.set(m.storageKey, []);
            chatScanByKey.get(m.storageKey).push({
                chatId,
                chatName,
                characterName,
                floors,
            });
        });
    });
}
let searchTerm = '';
let sortMode = 'dateDesc';      // dateDesc(新→旧) | dateAsc(旧→新) | nameAsc(名称)
const SORT_KEY = 'st_continuity_nai_img_sort';
try {
    const saved = localStorage.getItem(SORT_KEY);
    if (saved === 'dateDesc' || saved === 'dateAsc' || saved === 'nameAsc') sortMode = saved;
} catch (e) { /* ignore */ }
const blobUrlCache = new Map(); // path -> objectURL，避免重复 fetch
const replacedImageVersions = new Map(); // normalized path -> 替换原图后的版本串（防浏览器缓存旧图）

function ccoreImageUrlWithVersion(rawPath) {
    const base = toFetchUrl(rawPath);
    if (!base) return base;
    const key = normalizeMediaPath(rawPath);
    const v = replacedImageVersions.get(key);
    if (!v) return base;
    return `${base}${base.includes('?') ? '&' : '?'}v=${encodeURIComponent(v)}`;
}

function clearBlobUrlCacheForPath(rawPath) {
    const target = normalizeMediaPath(rawPath);
    if (!target) return;
    for (const key of Array.from(blobUrlCache.keys())) {
        if (normalizeMediaPath(key) !== target) continue;
        const url = blobUrlCache.get(key);
        if (url) {
            try { URL.revokeObjectURL(url); } catch { /* 忽略 */ }
        }
        blobUrlCache.delete(key);
    }
}

function invalidateImageCachesAfterReplace(rawPath) {
    clearBlobUrlCacheForPath(rawPath);
    try { imgHashCache.clear(); } catch { /* 忽略 */ }
    try { dupCache.clear(); } catch { /* 忽略 */ }
    try { dupReverse.clear(); } catch { /* 忽略 */ }
    try { presetRefs = null; presetRefsSignature = null; } catch { /* 忽略 */ }
}

/* ============ 角色/服装副本识别（方案 C：延迟加载 + 异步标记） ============ */
// 智绘姬角色/服装生图会双写：同一张图在 jiuguanStorage（文内）与
// configImageStorage（预设）各存一份物理文件。文内视图里这些「副本」加徽标识别。
// 判定思路：先给角色/服装引用图建索引（path/size/hash，数量少）；文内图先比 size，
// 不命中的直接跳过（不 fetch），size 疑似命中的才异步 fetch 做内容 hash 确认。
let presetRefs = null;           // [{path,size,source,name,hash}] 引用图索引
let presetRefsSignature = null;  // 引用图 path 集合签名（初始 null 确保空集合也完成首次初始化）
let _presetRefsReady = false;    // 预设引用索引是否已完成首次构建
let dupCache = new Map();        // 文内图 path -> {source,name}|null（null=已判定非副本）
let dupReverse = new Map();      // hash -> [{cat,name,path,configId?}] 内容反查（预设+文内对称）
let imgHashCache = new Map();    // path -> hash（删除反查/二级分组用，构建时填充）
let chatMetaByHash = new Map();  // hash -> {md5, change, yushe}（角色/服装图反查提示词/预设分组）
let dupCheckRunning = false;     // 防并发
let refsBuildPromise = null;     // 引用图索引构建共享 promise（多次触发只建一次）
const DUP_BATCH = 20;            // 每批确认的疑似副本数

/* ============ 分组维度（通用嵌套分组引擎） ============ */
// 角色/服装分类的二级分组开关：prompt(按提示词) | preset(按预设)，可叠加、默认不选。
// 存 localStorage 持久化（与 sortMode 同约定）。chat 分类已统一为可叠加维度。
let presetGroupDims = new Set(); // 角色/服装激活的维度
const DIMS_KEY = 'st_continuity_nai_img_dims';
function loadPresetGroupDims() {
    try {
        const saved = JSON.parse(localStorage.getItem(DIMS_KEY) || '[]');
        presetGroupDims = new Set(Array.isArray(saved) ? saved.filter(d => d === 'prompt' || d === 'preset') : []);
    } catch (e) { presetGroupDims = new Set(); }
}
function persistPresetGroupDims() {
    try { localStorage.setItem(DIMS_KEY, JSON.stringify([...presetGroupDims])); } catch (e) { /* 忽略 */ }
}
loadPresetGroupDims();

/* ============ 数据读取 ============ */

function getChatu8() {
    try {
        return extension_settings[CHATU8] || null;
    } catch (e) {
        return null;
    }
}

// 取单张图片的可用 src（优先服务端 path，否则回退 IndexedDB uuid）
async function resolveImageSrc(imgEntry) {
    if (!imgEntry) return null;
    // 服务端 path
    if (imgEntry.path) {
        if (blobUrlCache.has(imgEntry.path)) return blobUrlCache.get(imgEntry.path);
        try {
            const res = await fetch(imgEntry.path, { headers: getRequestHeaders() });
            if (res.ok) {
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                blobUrlCache.set(imgEntry.path, url);
                return url;
            }
        } catch (e) {
            errorLog('[图片管理] 读取服务端图片失败:', e);
        }
    }
    // IndexedDB uuid（文内生图本地存储时）
    if (imgEntry.uuid) {
        try {
            const db = await openChatu8ConfigDB();
            const data = await idbGet(db, imgEntry.uuid);
            if (data && data.data) {
                const mime = imgEntry.isVideo ? 'video/mp4' : 'image/png';
                return `data:${mime};base64,` + arrayBufferToBase64(data.data);
            }
        } catch (e) {
            errorLog('[图片管理] 读取 IndexedDB 图片失败:', e);
        }
    }
    return null;
}

// 从 configImageStorage[id] 取预设类图片 src
async function resolveConfigImageSrc(imageId) {
    const chatu8 = getChatu8();
    if (!chatu8 || !imageId) return null;
    const entry = chatu8.configImageStorage && chatu8.configImageStorage[imageId];
    if (entry && entry.path) {
        if (blobUrlCache.has(entry.path)) return blobUrlCache.get(entry.path);
        try {
            const res = await fetch(entry.path, { headers: getRequestHeaders() });
            if (res.ok) {
                const blob = await res.blob();
                const url = URL.createObjectURL(blob);
                blobUrlCache.set(entry.path, url);
                return url;
            }
        } catch (e) {
            errorLog('[图片管理] 读取预设图片失败:', e);
        }
    }
    // IndexedDB 回退（configImageStorage 无 path 时本地存储）
    try {
        const db = await openChatu8ConfigDB();
        const data = await idbGet(db, imageId);
        if (data && data.data) {
            const mime = (data.mimeType && data.mimeType.startsWith('video')) ? 'video/mp4' : 'image/png';
            const b64 = typeof data.data === 'string' && data.data.startsWith('data:')
                ? data.data
                : `data:${mime};base64,` + arrayBufferToBase64(data.data);
            return b64;
        }
    } catch (e) {
        errorLog('[图片管理] 读取预设 IndexedDB 图片失败:', e);
    }
    return null;
}

/* ============ IndexedDB 读取（config_images，与智绘姬同源） ============ */

let _dbPromise = null;
function openChatu8ConfigDB() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('chatu8_config_images', 2);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return _dbPromise;
}

function idbGet(db, id) {
    return new Promise((resolve, reject) => {
        const tx = db.transaction('config_images', 'readonly');
        const store = tx.objectStore('config_images');
        const req = store.get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

function arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary);
}

/* ============ 分组数据构建 ============ */

// 返回 [{ key, label, images:[{src, title, meta, dup}] }]
// pendingSet：收集 size 疑似命中角色/服装引用图的 path（供后台 fetch 确认）
function buildChatGroups(pendingSet) {
    const chatu8 = getChatu8();
    const storage = (chatu8 && chatu8.jiuguanStorage) || {};
    const needScan = chatGroupDims.has('character'); // 「按角色」激活才展开扫描归属
    // 收集所有图（带维度信息）
    const allImages = [];
    for (const md5 in storage) {
        const entry = storage[md5];
        if (!entry || !Array.isArray(entry.images) || entry.images.length === 0) continue;
        const change = entry.change || '';
        const label = change || '(未命名提示词)';
        const yushe0 = (entry.images[0] && entry.images[0].genParams && entry.images[0].genParams.yushe) || '';
        // 当前选中图：智绘姬 entry.index 是「按 date 排序后」的索引。复刻排序定位 uuid。
        // 仅 server 侧（jiuguanStorage）视图内定位；db 侧图不在遍历范围（常见场景 db 为空）。
        const currentUuid = (() => {
            if (typeof entry.index !== 'number' || entry.index < 0 || entry.images.length === 0) return '';
            const sorted = entry.images
                .map((im, i) => ({ im, i, d: im.date || 0 }))
                .sort((a, b) => a.d - b.d);
            const cur = sorted[Math.min(entry.index, sorted.length - 1)];
            return (cur && cur.im && cur.im.uuid) || '';
        })();
        // 扫描归属（全部已扫描聊天聚合）：storageKey → [{chatId, chatName, characterName, floors}]
        const scanRecords = needScan ? (chatScanByKey.get(md5) || null) : null;
        entry.images.forEach((img, idx) => {
            const yushe = (img.genParams && img.genParams.yushe) || yushe0;
            const base = {
                entry: img,
                title: `${label} #${idx + 1}`,
                meta: img.genParams || null,
                date: img.date || 0, // 供组内按日期排序
                path: img.path || '', // 文件路径（lightbox 显示）
                dup: judgeChatImage(img, pendingSet), // 角色/服装副本标记（可为 null）
                chatMeta: { md5, change, yushe, uuid: img.uuid || '' }, // 供 chatMetaByHash 填充 / 二级分组 / 对侧 key
                isCurrent: !!(currentUuid && img.uuid && img.uuid === currentUuid), // 智绘姬当前选中图
            };
            // 「按角色」且该提示词有扫描归属：每张图按扫描记录展开（同一提示词跨聊天/角色时在各组都出现）
            if (needScan && scanRecords && scanRecords.length > 0) {
                scanRecords.forEach(rec => {
                    allImages.push({ ...base, scanInfo: rec });
                });
            } else {
                // 无扫描归属（未扫描）或未按角色：scanInfo=null → 「未扫描」组
                allImages.push({ ...base, scanInfo: needScan ? null : undefined });
            }
        });
    }
    // 「只看当前选中」：仅文生图 + 按提示词维度激活时有意义。过滤掉非当前选中图。
    if (chatOnlyCurrent && chatGroupDims.has('prompt')) {
        for (let i = allImages.length - 1; i >= 0; i--) {
            if (!allImages[i].isCurrent) allImages.splice(i, 1);
        }
    }
    if (allImages.length === 0) return [];
    // 激活维度（全可叠加）。空=全部按排序铺开（单组，不按任何维度分组）。
    // 维度顺序跟随点击选择顺序（与角色/服装一致）；character 是复合层，展开为 角色→聊天→楼层。
    const dims = [];
    for (const d of chatGroupDims) {
        if (d === 'character') dims.push({ key: 'character' }, { key: 'chat' }, { key: 'floor' });
        else dims.push({ key: d });
    }
    // 无激活维度 → 铺开：单组「全部图片」叶子（含全部图，标题显示总数+最新日期）
    if (dims.length === 0) {
        let maxDate = 0;
        allImages.forEach(im => { if (im.date && im.date > maxDate) maxDate = im.date; });
        return [{ key: 'all', label: '全部图片', date: maxDate, children: [], images: allImages }];
    }
    // 用通用嵌套引擎按维度逐层分组
    return buildNestedGroupTree(allImages, dims);
}

// 同步判断一张文内图是否疑似角色/服装副本：
//  - 已判定过 → 返回缓存结果
//  - size 不命中引用图集合 → 记为 null（非副本），无需 fetch
//  - size 疑似命中 → 把 path 记入 pendingSet，返回 null（等待后台 fetch 确认）
function judgeChatImage(img, pendingSet) {
    // 兼容：直接传原图 entry（无 chatMeta）或包装对象（含 chatMeta/entry）
    const entry = img.entry || img;
    const path = entry.path || '';
    if (!path || !presetRefs || presetRefs.length === 0) return null;
    if (dupCache.has(path)) return dupCache.get(path);
    const size = typeof entry.size === 'number' ? entry.size : null;
    if (size === null || !presetRefs.some(r => r.size === size)) {
        dupCache.set(path, null);
        return null;
    }
    if (pendingSet) pendingSet.set(path, img.chatMeta || null); // Map<path, meta>
    return null;
}

// 内容指纹：优先 crypto.subtle SHA-256（安全上下文），否则 FNV-1a 64bit 兜底
async function hashBuffer(buf) {
    try {
        if (crypto.subtle && crypto.subtle.digest) {
            const d = await crypto.subtle.digest('SHA-256', buf);
            return Array.from(new Uint8Array(d)).slice(0, 16)
                .map(b => b.toString(16).padStart(2, '0')).join('');
        }
    } catch (e) { /* 回退 FNV */ }
    const view = new Uint8Array(buf);
    let h1 = 0x811c9dc5, h2 = 0x811c9dc5;
    for (let i = 0; i < view.length; i++) {
        h1 = Math.imul(h1 ^ view[i], 0x01000193) >>> 0;
        if ((i & 3) === 3) h2 = Math.imul(h2 ^ view[i], 0x01000193) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

async function fetchBuffer(path) {
    const res = await fetch(path, { headers: getRequestHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.arrayBuffer();
}

// 构建角色/服装引用图索引（path/size/hash）。仅当引用图集合变化时重建；
// 重建会清空 dupCache（旧判定可能失效），需要重新判定。
async function buildPresetRefs() {
    const chatu8 = getChatu8();
    if (!chatu8) {
        presetRefs = [];
        dupReverse = new Map();
        _presetRefsReady = true;
        return;
    }
    const storage = chatu8.configImageStorage || {};
    const refs = [];
    for (const [type, map] of [['character', chatu8.characterPresets], ['outfit', chatu8.outfitPresets]]) {
        for (const name in (map || {})) {
            const preset = map[name];
            const ids = (preset && Array.isArray(preset.photoImageIds)) ? preset.photoImageIds : [];
            for (const configId of ids) {
                const entry = storage[configId];
                if (entry && entry.path) refs.push({ path: entry.path, source: type, name, configId });
            }
        }
    }
    const sig = refs.map(r => r.path).join('|');
    if (sig === presetRefsSignature) return;
    presetRefsSignature = sig;
    _fullScanned = false; // 引用图变化 → 全量扫描需重跑
    const indexed = [];
    const reverse = new Map();
    for (let i = 0; i < refs.length; i += DUP_BATCH) {
        const batch = refs.slice(i, i + DUP_BATCH);
        await Promise.all(batch.map(async (r) => {
            try {
                const buf = await fetchBuffer(r.path);
                const hash = await hashBuffer(buf);
                indexed.push({ ...r, size: buf.byteLength, hash });
                imgHashCache.set(r.path, hash);
                // 反向索引：hash → 预设引用（含 configId，供删除定位）
                if (!reverse.has(hash)) reverse.set(hash, []);
                reverse.get(hash).push({ cat: r.source, name: r.name, path: r.path, configId: r.configId });
            } catch (e) { /* 单张读取失败跳过 */ }
        }));
    }
    presetRefs = indexed;
    dupReverse = reverse;
    dupCache = new Map(); // 引用图变化 → 旧判定清空重判
    _presetRefsReady = true;
}

function ensurePresetRefs() {
    if (!refsBuildPromise) {
        refsBuildPromise = buildPresetRefs().finally(() => { refsBuildPromise = null; });
    }
    return refsBuildPromise;
}

// 后台分批确认 size 疑似命中的图，完成后整体重渲一次（徽标出现）
// pendingMap: Map<path, meta>（meta 含 md5/change/yushe，供 chatMetaByHash 填充）
async function runDupCheck(pendingMap) {
    if (dupCheckRunning || !pendingMap || pendingMap.size === 0) return;
    dupCheckRunning = true;
    const paths = [...pendingMap.keys()];
    try {
        for (let i = 0; i < paths.length; i += DUP_BATCH) {
            const batch = paths.slice(i, i + DUP_BATCH);
            await Promise.all(batch.map(async (path) => {
                // 已判定过的图：跳过 fetch，但补齐缺失的 chatMetaByHash（hash 已有则直接补 meta）
                if (dupCache.has(path)) {
                    const cachedHash = imgHashCache.get(path);
                    const meta = pendingMap.get(path);
                    if (cachedHash && meta && meta.md5 && !chatMetaByHash.has(cachedHash)) {
                        chatMetaByHash.set(cachedHash, meta);
                    }
                    return;
                }
                try {
                    const buf = await fetchBuffer(path);
                    const hash = await hashBuffer(buf);
                    imgHashCache.set(path, hash);
                    const hit = presetRefs.find(r => r.size === buf.byteLength && r.hash === hash);
                    dupCache.set(path, hit ? { source: hit.source, name: hit.name } : null);
                    // 记录文内图 meta（供角色/服装图反查提示词/预设分组）
                    const meta = pendingMap.get(path);
                    if (meta && meta.md5) chatMetaByHash.set(hash, meta);
                    // 命中文内副本时也并入反向索引（与预设引用同一 hash 桶），删除任一侧可对称查全
                    if (hit && dupReverse.has(hash)) {
                        const list = dupReverse.get(hash);
                        if (!list.some(x => x.cat === 'chat' && x.path === path)) {
                            list.push({ cat: 'chat', path });
                        }
                    }
                } catch (e) {
                    dupCache.set(path, null); // 读取失败按非副本处理，避免反复重试
                }
            }));
        }
    } finally {
        dupCheckRunning = false;
    }
    render(); // 判定完成，重渲（页码保留）让徽标出现
}

// 角色/服装预设：遍历预设对象 → photoImageIds
// 支持通用嵌套分组：外层按预设名，内层按激活维度（prompt/preset，可叠加）。
// 内层分组数据来自 chatMetaByHash（hash 反查文内 md5/change/yushe）。
function buildPresetGroups(presetType) {
    const chatu8 = getChatu8();
    if (!chatu8) return [];
    const map = presetType === 'character' ? chatu8.characterPresets : chatu8.outfitPresets;
    const storage = chatu8.configImageStorage || {};
    if (!map) return [];
    const groups = [];
    // 激活的嵌套维度（localStorage 持久化，可叠加）；字符串转 {key} 供通用引擎消费
    const dims = [...presetGroupDims].map(d => ({ key: d }));
    for (const name in map) {
        const preset = map[name];
        const ids = (preset && Array.isArray(preset.photoImageIds)) ? preset.photoImageIds : [];
        if (ids.length === 0) continue;
        let date = 0;
        const images = ids.map((id, idx) => {
            const sd = (storage[id] && storage[id].date) || 0;
            if (sd && sd > date) date = sd;
            const path = (storage[id] && storage[id].path) || '';
            // 反查文内 meta（hash → chatMetaByHash）
            const hash = (path && imgHashCache.get(path)) || null;
            const meta = (hash && chatMetaByHash.get(hash)) || null;
            return {
                imageId: id,
                title: `${name} #${idx + 1}`,
                date: sd, // 供组内按日期排序
                path, // 文件路径（lightbox 显示）
                presetName: name, // 供删除定位
                hash, // 反查键
                meta, // {md5, change, yushe} 或 null
                // 反向副本角标：hash 在 chatMetaByHash 有记录 → 文内生图里也有对应副本
                dup: (hash && chatMetaByHash.has(hash))
                    ? { source: 'chat', name: '文生图' }
                    : null,
            };
        });
        // 无嵌套维度：保持原有单层分组（按预设名）
        if (dims.length === 0) {
            groups.push({ key: 'preset:' + name, label: name, images, date });
            continue;
        }
        // 有嵌套维度：按维度逐层构建子树（通用嵌套分组），顶层是「预设名」组，其 children 为维度分组
        const children = buildNestedGroupTree(images, dims);
        groups.push({ key: 'preset:' + name, label: name, date, children, images: [] });
    }
    return groups;
}

// 通用嵌套分组：把图片列表按维度序列逐层分组（递归）。
// 每个维度：{ key }，树的中间节点有 children，叶子节点有 images（叶子即最后一维分组，label 非空）。
// node = { key, label, date, children?: [node], images?: [img] }
function buildNestedGroupTree(items, dims) {
    // 按剩余维度序列分组；返回该层节点
    const groupLayer = (list, layerIndex) => {
        const dim = dims[layerIndex];
        const byKey = new Map();
        for (const img of list) {
            const label = getDimLabel(dim, img);
            const key = `${dim.key}:${label}`;
            if (!byKey.has(key)) byKey.set(key, { key, label, children: [], images: [] });
            byKey.get(key).images.push(img);
        }
        const isLast = layerIndex >= dims.length - 1;
        const nodes = [];
        for (const [key, node] of byKey) {
            let date = 0;
            node.images.forEach(im => { if (im.date && im.date > date) date = im.date; });
            if (isLast) {
                // 最后一维：叶子，持有图片（label 非空，标题显示「名字 (数量 · 日期)」）
                nodes.push({ key, label: node.label, date, children: [], images: node.images });
            } else {
                // 非最后一维：中间节点，递归细分
                const children = groupLayer(node.images, layerIndex + 1);
                nodes.push({ key, label: node.label, date, children, images: [] });
            }
        }
        return nodes;
    };
    return groupLayer(items, 0);
}

// 嵌套维度 → 图片的分组 label（提示词/预设/角色/楼层）
function getDimLabel(dim, img) {
    const meta = img.meta;
    if (dim.key === 'prompt') {
        // 文内图：chatMeta.change；角色/服装图：meta.change（chatMetaByHash 反查的提示词原文，兼容 resolvedPrompt）
        return (img.chatMeta && img.chatMeta.change)
            || (meta && (meta.change || meta.resolvedPrompt))
            || img.title.split(' #')[0]
            || '(未命名提示词)';
    }
    if (dim.key === 'preset') {
        return (meta && meta.yushe) || (img.chatMeta && img.chatMeta.yushe) || '未关联预设';
    }
    if (dim.key === 'character') {
        // 聊天扫描的角色归属
        return (img.scanInfo && img.scanInfo.characterName) || '未扫描';
    }
    if (dim.key === 'chat') {
        // 聊天扫描的聊天名（多聊天聚合，聊天外可见）
        return (img.scanInfo && img.scanInfo.chatName) || '未知聊天';
    }
    if (dim.key === 'floor') {
        // 聊天扫描的楼层（取第一个；单图多楼层时显示最早楼层）
        const floors = (img.scanInfo && img.scanInfo.floors) || [];
        return floors.length ? `#${floors[0]}` : '未知楼层';
    }
    return '未知';
}

/* ============ 渲染（分组分页：顶部页码导航） ============ */

const LEAF_GROUPS_PER_PAGE = 12;  // 方案 A：每页叶子组数上限（按叶子组数量分页，不切断顶层节点）
const NODE_IMAGES_PER_PAGE = 12;  // 叶子组内每页图片数（组内分页替代「展开剩余」）
const NODE_CHILDREN_PER_PAGE = 5; // 中间节点每页子组数（角色/聊天等内部翻页）
const PROMPT_LABEL_MAX = 40;      // 提示词分组名截断长度（超出显示「…」+ 点击展开）

function getGroups(pendingSet) {
    let groups;
    if (currentCat === 'chat') groups = buildChatGroups(pendingSet);
    else if (currentCat === 'character') groups = buildPresetGroups('character');
    else if (currentCat === 'outfit') groups = buildPresetGroups('outfit');
    else groups = [];
    // 排序：日期降序/升序/名称（顶层组）
    sortGroupNodes(groups);
    return groups;
}

// 通用：对一组分组节点排序（按 sortMode），并递归排序 children 与组内图片
function sortGroupNodes(nodes) {
    if (!Array.isArray(nodes)) return;
    const cmpDate = sortMode === 'dateAsc'
        ? (a, b) => (a.date || 0) - (b.date || 0)
        : (a, b) => (b.date || 0) - (a.date || 0);
    const cmpName = (a, b) => a.label.localeCompare(b.label, 'zh');
    nodes.sort(sortMode === 'nameAsc' ? cmpName : cmpDate);
    for (const g of nodes) {
        if (g.children && g.children.length) {
            sortGroupNodes(g.children);
        } else {
            if (sortMode === 'dateAsc') g.images.sort((x, y) => (x.date || 0) - (y.date || 0));
            else if (sortMode === 'dateDesc') g.images.sort((x, y) => (y.date || 0) - (x.date || 0));
        }
    }
}

// 全局缓存当前过滤后的分组列表与当前页码（分页用）
let _allGroups = [];
let _pages = [];      // 方案 D 页划分：[{start,end}]（_allGroups 顶层索引区间）
let _currentPage = 1;
let _totalPages = 1;
// 节点内分页状态：pathKey -> 页码（叶子=图片页，中间=子组页）；整体 render 时清空重建
let nodePageMap = new Map();
// 折叠态持久化：pathKey -> true/false（翻页重建内容区后保留折叠；全部折叠/展开基于真实树）
let collapseMap = new Map();
// 叶子组默认折叠：当叶子组数量多（分组层级深/数量大）时，未手动操作过的叶子组默认收起
let _defaultCollapseLeaf = false;
const LEAF_COLLAPSE_THRESHOLD = 12; // 总叶子组数 ≥ 此值 → 默认折叠叶子组

// 统计组内叶子组数量（递归；叶子组=真正装图片的组）
function countLeafGroups(g) {
    if (!g) return 0;
    if (g.children && g.children.length) {
        return g.children.reduce((n, c) => n + countLeafGroups(c), 0);
    }
    return 1; // 叶子组本身
}

function collectLeafImages(nodes, out = []) {
    for (const g of (nodes || [])) {
        if (!g) continue;
        if (Array.isArray(g.children) && g.children.length > 0) {
            collectLeafImages(g.children, out);
        } else if (Array.isArray(g.images) && g.images.length > 0) {
            for (const img of g.images) out.push(img);
        }
    }
    return out;
}

// 方案 A：按叶子组数量分页，不切断顶层节点。
// 遍历 _allGroups 顶层节点，贪心累计各节点的叶子组数，
// 超过 LEAF_GROUPS_PER_PAGE 即翻页；单个超限节点独占一页（顶层语义完整）。
// 单层分组时叶子组=顶层节点，天然适用（「最大节点=最小节点」）。
// 返回页数组 [{ start, end }]（start/end 为 _allGroups 的顶层索引区间，含头不含尾）。
function computePages() {
    const pages = [];
    if (!_allGroups.length) return pages;
    let start = 0;
    let acc = 0;
    for (let i = 0; i < _allGroups.length; i++) {
        const count = countLeafGroups(_allGroups[i]);
        // 当前页非空且加入会超限 → 封页开新页
        if (acc > 0 && acc + count > LEAF_GROUPS_PER_PAGE) {
            pages.push({ start, end: i });
            start = i;
            acc = 0;
        }
        acc += count;
    }
    if (start < _allGroups.length) pages.push({ start, end: _allGroups.length });
    return pages;
}

/* ============ 图片收藏（红心，独立于预设标签） ============ */
// 内存缓存：key -> {key, cat, path, tags, createdAt, updatedAt}（读 configManager）
let favMap = new Map();

// 从 configManager 重载收藏缓存
function reloadFavs() {
    const favs = configManager.getNaiImageFavorites();
    favMap = new Map((favs.items || []).map(f => [f.key, f]));
    return favMap;
}

// 图片唯一 key（与 imgKey 一致：chat=uuid/path，character/outfit=configId）
// 收藏 tab 的项自带 key（含 cat），直接复用；图片管理的项走 imgKey 构造
function favKeyFor(img) {
    if (img && typeof img.key === 'string' && img.key.includes(':')) return img.key;
    return imgKey(img);
}

function isFavorited(img) {
    if (img?.source === 'ccore' || getMediaSource() === 'ccore') {
        return isCcoreImageFavorited(img?.path || '');
    }
    if (favMap.size === 0) reloadFavs();
    return favMap.has(favKeyFor(img));
}

// 切换收藏（只收藏/取消，不弹标签窗；标签在收藏 tab 内管理）
// B2 双向联动：若该图是双写副本（dupReverse 反查到对侧），对侧 key 一并收藏/取消。
function toggleFavoriteImage(img) {
    if (img?.source === 'ccore' || getMediaSource() === 'ccore') {
        return toggleCcoreFavoriteForManager(img);
    }
    const key = favKeyFor(img);
    const existed = favMap.has(key);
    // 收集对侧 key（同内容 hash 桶里其它 cat 的项）——双向图红心同步
    const otherKeys = findDupFavKeys(img);
    if (existed) {
        favMap.delete(key);
        otherKeys.forEach(k => favMap.delete(k.key));
    } else {
        const now = Date.now();
        const myPath = img.path || (img.entry && img.entry.path) || '';
        const myHash = myPath && imgHashCache.get(myPath) || '';
        favMap.set(key, { key, cat: currentCat, path: myPath, hash: myHash, tags: [], createdAt: now, updatedAt: now });
        // 对侧项：若无对应记录则补建（path/hash 从 dupReverse 项取，双向红心同步）
        otherKeys.forEach(dup => {
            if (!favMap.has(dup.key)) {
                favMap.set(dup.key, {
                    key: dup.key,
                    cat: dup.cat,
                    path: dup.path || '',
                    hash: myHash, // 同内容，hash 一致
                    tags: [],
                    createdAt: now,
                    updatedAt: now,
                });
            }
        });
    }
    persistFavs();
    showToast(doc, existed ? '已取消收藏' : '已收藏 ♥', existed ? 'info' : 'success');
    // 重渲图片管理：同步所有相同内容图的红心状态（含双向副本在不同分组/缩略图）
    if (window.__refreshImageManagerFavs) window.__refreshImageManagerFavs();
    return !existed;
}

// 反查当前图的对侧收藏 key（dupReverse 同 hash 桶里其它 cat 的项）
function findDupFavKeys(img) {
    const path = img.path || (img.entry && img.entry.path) || '';
    const hash = path && imgHashCache.get(path);
    if (!hash || !dupReverse.has(hash)) return [];
    const chatMeta = chatMetaByHash.get(hash) || null;
    const chatUuid = (chatMeta && chatMeta.uuid) || '';
    const out = [];
    for (const d of dupReverse.get(hash)) {
        if (d.cat === 'chat') {
            // 文内图 key = chat:<uuid>（优先）或 chat:<path>
            const k = chatUuid ? 'chat:' + chatUuid : (d.path ? 'chat:' + d.path : '');
            if (k && k !== imgKey(img)) out.push({ cat: 'chat', key: k, path: d.path });
        } else {
            // 角色/服装 key = <cat>:<configId>
            if (d.configId) out.push({ cat: d.cat, key: d.cat + ':' + d.configId, path: d.path });
        }
    }
    return out;
}

// 批量收藏已选（管理模式「收藏已选」）
function favoriteSelectedImages() {
    if (getMediaSource() === 'ccore') return favoriteCcoreSelectedImages();
    const items = [];
    for (const img of collectLeafImages(_allGroups)) {
        if (selectedSet.has(imgKey(img)) && !favMap.has(favKeyFor(img))) {
            const now = Date.now();
            const p = img.path || (img.entry && img.entry.path) || '';
            favMap.set(favKeyFor(img), {
                key: favKeyFor(img),
                cat: currentCat,
                path: p,
                hash: (p && imgHashCache.get(p)) || '',
                tags: [],
                createdAt: now,
                updatedAt: now,
            });
            items.push(img);
        }
    }
    persistFavs();
    showToast(doc, items.length ? `已收藏 ${items.length} 张` : '已全部收藏过', items.length ? 'success' : 'info');
    render();
}

function persistFavs() {
    configManager.setNaiImageFavorites({
        tags: configManager.getNaiImageFavorites().tags || [],
        items: Array.from(favMap.values()),
    });
    try { saveSettings(); } catch (e) { /* 忽略 */ }
}

// 收藏的红心按钮（缩略图 / lightbox 通用）
function buildFavBtn(img, isLb) {
    const btn = doc.createElement('button');
    btn.className = 'np-img-fav' + (isLb ? ' np-img-fav-lb' : '');
    const on = isFavorited(img);
    btn.textContent = on ? '♥' : '♡';
    btn.classList.toggle('on', on);
    btn.title = on ? '取消收藏' : '收藏';
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const now = toggleFavoriteImage(img);
        btn.textContent = now ? '♥' : '♡';
        btn.classList.toggle('on', now);
        btn.title = now ? '取消收藏' : '收藏';
        // 通知收藏 tab 刷新（若激活）
        if (window.__refreshImageFavTab) window.__refreshImageFavTab();
    });
    return btn;
}

/* ============ 管理模式（勾选 + 批量删除） ============ */
let manageMode = false;            // 管理模式开关
const selectedSet = new Set();     // 已选图片唯一 key（见 imgKey）

// 图片项的唯一 key（跨分组稳定，重渲不丢失选择）
function imgKey(img) {
    if (img?.source === 'ccore') return img.key || img.path || '';
    if (currentCat === 'chat') return 'chat:' + (img.entry?.uuid || img.path);
    return currentCat + ':' + img.imageId;
}

// 选择状态 → 勾选框
function isSelected(img) { return selectedSet.has(imgKey(img)); }
function toggleSelect(img) {
    const k = imgKey(img);
    if (selectedSet.has(k)) selectedSet.delete(k);
    else selectedSet.add(k);
    updateBatchBar();
}

function updateBatchBar() {
    if (!doc) return;
    if (getMediaSource() === 'ccore') return updateCcoreBatchBar();
    const bar = doc.getElementById('np-img-batchbar');
    const count = doc.getElementById('np-img-sel-count');
    const del = doc.getElementById('np-img-sel-delete');
    const fav = doc.getElementById('np-img-sel-fav');
    if (bar) bar.style.display = manageMode ? 'flex' : 'none';
    if (count) count.textContent = `已选 ${selectedSet.size} 张`;
    // 反向索引未就绪时删除按钮恒置灰（跑完才能点）
    const ready = isDeleteReady();
    if (del) {
        del.disabled = !ready || selectedSet.size === 0;
        del.title = ready ? '删除已选图片' : '副本识别中，完成前不可删除';
    }
    // 收藏已选：未选中置灰
    if (fav) fav.disabled = selectedSet.size === 0;
    // 管理模式：隐藏红心（避免与管理操作混在一起），显示勾选框
    doc.querySelectorAll('.np-img-fav').forEach(f => { f.style.display = manageMode ? 'none' : 'block'; });
    doc.querySelectorAll('.np-img-check').forEach(cb => {
        cb.style.display = manageMode ? 'block' : 'none';
    });
}

// 管理模式开关
function setManageMode(on) {
    manageMode = on;
    const btn = doc.getElementById('np-img-manage');
    if (btn) {
        btn.textContent = on ? '取消管理' : '管理模式';
        btn.classList.toggle('active', on);
    }
    if (!on) selectedSet.clear();
    // 分组头全选按钮显隐
    doc.querySelectorAll('.np-img-group-sel').forEach(b => { b.style.display = on ? 'inline-block' : 'none'; });
    updateBatchBar();
    render(); // 重渲以显示/隐藏勾选框
}

// 构建图片项的删除定位信息（供 ImageDelete 使用）
function buildDeleteItem(img) {
    const base = { cat: currentCat, path: img.path || '' };
    if (currentCat === 'chat') {
        base.entry = img.entry;
        base.hash = (img.entry && img.entry.path && imgHashCache.get(img.entry.path)) || undefined;
    } else {
        base.configId = img.imageId;
        base.presetName = img.presetName;
        base.presetType = currentCat;
        base.hash = (img.path && imgHashCache.get(img.path)) || undefined;
    }
    return base;
}

// 删除前确保反向索引完整：遍历全部 jiuguanStorage 图（不受当前视图限制），
// size 疑似命中预设引用图的才 fetch 比对；幂等（dupCache 已判定则跳过）。
let _fullScanPromise = null;
let _fullScanned = false; // 全量扫描完成标志（防 render 循环触发）
function ensureFullDupScan() {
    if (_fullScanned) return Promise.resolve();
    if (!_fullScanPromise) {
        _fullScanPromise = (async () => {
            await ensurePresetRefs();
            if (!presetRefs || presetRefs.length === 0) { _fullScanned = true; return; }
            const chatu8 = getChatu8();
            const storage = (chatu8 && chatu8.jiuguanStorage) || {};
            const pending = new Map();
            for (const md5 in storage) {
                const entry = storage[md5];
                if (!entry || !Array.isArray(entry.images)) continue;
                for (const img of entry.images) {
                    const path = img.path || '';
                    if (!path) continue;
                    const yushe = (img.genParams && img.genParams.yushe) || '';
                    const meta = { md5, change: entry.change || '', yushe };
                    if (typeof img.size !== 'number') { dupCache.set(path, null); continue; }
                    // 已判定过的图：仅当 chatMetaByHash 缺 meta 时才补（runDupCheck 走缓存补 meta 分支）
                    if (dupCache.has(path)) {
                        const h = imgHashCache.get(path);
                        if (h && meta.md5 && !chatMetaByHash.has(h)) pending.set(path, meta);
                        continue;
                    }
                    if (presetRefs.some(r => r.size === img.size)) {
                        pending.set(path, meta);
                    }
                }
            }
            if (pending.size > 0) await runDupCheck(pending);
            _fullScanned = true;
        })().finally(() => { _fullScanPromise = null; });
    }
    return _fullScanPromise;
}

// 批量删除已选图片（逐张走副本确认）
async function deleteSelected() {
    if (getMediaSource() === 'ccore') return deleteCcoreSelected();
    if (selectedSet.size === 0) return;
    // 先补全反向索引（可能不在文生图视图），再检查就绪
    try { await ensureFullDupScan(); } catch (e) { /* 扫描失败不阻塞删除，仅提示 */ }
    syncDupContext();
    if (!isDeleteReady()) {
        showToast(doc, '副本识别未完成，请稍候再试', 'error');
        return;
    }
    // 从当前分组收集所选图片对象（selectedSet 的 key 可能在重渲后丢失引用，这里重建）
    const items = [];
    const seenKeys = new Set();
    for (const img of collectLeafImages(_allGroups)) {
        const k = imgKey(img);
        if (selectedSet.has(k) && !seenKeys.has(k)) {
            seenKeys.add(k);
            items.push(buildDeleteItem(img));
        }
    }
    if (items.length === 0) return;
    // 批量删除：只弹一次汇总确认，不逐张弹窗
    await deleteImageItems(items);
    // 删除完成后清空选择、退出管理模式（ImageDelete 内 onChanged 会重渲）
    selectedSet.clear();
    setManageMode(false);
}

// 向 ImageDelete 注入反向索引与变更回调（渲染后同步，删除后重渲）
function syncDupContext() {
    setDupContext({
        dupMap: dupCache,
        reverseMap: dupReverse,
        ready: _presetRefsReady && !dupCheckRunning && !_fullScanPromise,
        onChanged: () => render(),
        // 删除成功后清理对应收藏，并刷新收藏 tab
        onAfterDelete: (item) => {
            removeFavByDeletedItem(item);
            if (window.__refreshImageFavTab) window.__refreshImageFavTab();
        },
    });
}

// 图片被删除后移除对应收藏（chat 用 entry.path/uuid，预设用 configId）
function removeFavByDeletedItem(item) {
    if (!item) return;
    let key = null;
    if (item.cat === 'chat') {
        const uuid = item.entry && item.entry.uuid;
        const p = item.path;
        if (uuid) key = 'chat:' + uuid;
        else if (p) key = 'chat:' + p;
    } else {
        key = item.cat + ':' + item.configId;
    }
    if (!key) return;
    if (favMap.has(key)) {
        favMap.delete(key);
        persistFavs();
    }
}

// 删除 lightbox 当前查看的图片（复用管理模式的删除入口）
async function deleteLightboxImage() {
    if (getMediaSource() === 'ccore' || _lbList[_lbIndex]?.source === 'ccore') {
        return deleteCcoreLightboxImage();
    }
    if (!_lbList.length || _lbIndex < 0) return;
    const item = buildDeleteItem(_lbList[_lbIndex]);
    if (!item || !item.path) return;
    // 删除前补全反向索引，确保副本提示准确
    try { await ensureFullDupScan(); } catch (e) { /* 不阻塞 */ }
    syncDupContext();
    // 索引未就绪不允许删除（与批量删除一致，防误删双写另一份）
    if (!isDeleteReady()) {
        showToast(doc, '副本识别未完成，请稍候再试', 'error');
        return;
    }
    // 仅在真正删除成功后才关闭 lightbox（取消/失败时保持预览不关闭）
    const deleted = await deleteImageItem(item);
    if (!deleted) return;
    closeLightbox();
    // onChanged（ImageDelete 内）已触发 render 重渲列表
}

// 截断过长分组名（提示词分组名可能很长；嵌套分组的子组同样适用）
function makeGroupTitle(g) {
    const full = g.label || '';
    if (full.length > PROMPT_LABEL_MAX) {
        const short = full.slice(0, PROMPT_LABEL_MAX) + '…';
        return { short, full, truncated: true };
    }
    return { short: full, full, truncated: false };
}

function appendGroups(start, end) {
    if (!doc) return;
    const list = doc.getElementById('np-img-list');
    if (!list) return;

    for (let i = start; i < end && i < _allGroups.length; i++) {
        appendGroupNode(_allGroups[i], list, 0);
    }
}

// 通用递归渲染分组节点：叶子组渲染图片网格（组内分页）；父组渲染子分组头 + 递归 children（组内分页）。
// depth 用于缩进嵌套层级的样式（CSS 类 np-img-group-depth-{depth}）。
// pathKey 用于节点内分页状态定位（父路径 + 自身 key，保证多层级唯一）。
function appendGroupNode(g, parent, depth, pathKey) {
    if (!g) return;
    const key = g.key || g.label || 'node';
    const myPath = pathKey ? `${pathKey}::${key}` : key;
    const groupEl = doc.createElement('div');
    groupEl.className = 'np-img-group np-img-group-depth-' + Math.min(depth, 3);
    const isLeaf = !(g.children && g.children.length);

    const header = doc.createElement('div');
    header.className = 'np-img-group-header';
    const titleInfo = makeGroupTitle(g);

    // 折叠/展开按钮（每个分组节点都有；折叠隐藏内容区）。
    // 折叠态持久化到 collapseMap（翻页重建内容区后保留；全部折叠/展开基于真实树）。
    // 叶子组默认折叠：用户未手动操作过（collapseMap 无记录）且叶子组多时默认收起。
    const applyCollapsed = () => {
        let collapsed;
        if (collapseMap.has(myPath)) {
            collapsed = collapseMap.get(myPath) === true;
        } else {
            collapsed = isLeaf && _defaultCollapseLeaf;
        }
        groupEl.classList.toggle('collapsed', collapsed);
        collapse.textContent = collapsed ? '▸' : '▾';
    };
    const collapse = doc.createElement('button');
    collapse.className = 'np-img-group-collapse';
    collapse.textContent = '▾';
    collapse.title = '折叠/展开';
    collapse.addEventListener('click', () => {
        const currentCollapsed = collapseMap.has(myPath)
            ? collapseMap.get(myPath) === true
            : (isLeaf && _defaultCollapseLeaf);
        collapseMap.set(myPath, !currentCollapsed);
        applyCollapsed();
    });
    header.appendChild(collapse);
    applyCollapsed();

    const title = doc.createElement('span');
    title.className = 'np-img-group-title';
    // 每个分组节点都显示数量（中间节点递归统计子树总数）；日期只在叶子组显示
    let dateLabel = '';
    if (isLeaf && g.date) {
        try {
            const d = new Date(g.date);
            const pad = (n) => String(n).padStart(2, '0');
            dateLabel = ` · ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        } catch (e) { /* ignore */ }
    }
    const count = countGroupImages(g);
    title.textContent = `${titleInfo.short} (${count}${dateLabel})`;
    header.appendChild(title);

    // 中间节点：一键「全部折叠 / 全部展开」整棵子树（基于真实树，不受组内分页影响）
    if (!isLeaf) {
        const allWrap = doc.createElement('span');
        allWrap.className = 'np-img-group-alltoggle';
        const mkAll = (label, collapseValue) => {
            const b = doc.createElement('button');
            b.className = 'np-img-node-page np-img-node-alltoggle';
            b.textContent = label;
            b.addEventListener('click', () => {
                const subtree = [];
                const collect = (n, path) => {
                    if (!n) return;
                    const p = path ? `${path}::${n.key || n.label || 'node'}` : (n.key || n.label || 'node');
                    if (n.children && n.children.length) {
                        n.children.forEach(c => collect(c, p));
                    }
                    subtree.push(p);
                };
                g.children.forEach(c => collect(c, myPath));
                subtree.forEach(p => collapseMap.set(p, collapseValue));
                render();
            });
            return b;
        };
        allWrap.appendChild(mkAll('全部折叠', true));
        allWrap.appendChild(mkAll('全部展开', false));
        header.appendChild(allWrap);
    }

    // 管理模式：分组级全选 / 全不选（中间节点收集整棵子树图片，叶子收集自身）
    if (manageMode) {
        const selWrap = doc.createElement('span');
        selWrap.className = 'np-img-group-sel';
        const allBtn = doc.createElement('button');
        allBtn.className = 'np-img-group-sel-all';
        allBtn.textContent = '全选';
        allBtn.addEventListener('click', () => {
            collectGroupImages(g).forEach(img => selectedSet.add(imgKey(img)));
            updateBatchBar();
            render();
        });
        selWrap.appendChild(allBtn);
        const noneBtn = doc.createElement('button');
        noneBtn.className = 'np-img-group-sel-none';
        noneBtn.textContent = '全不选';
        noneBtn.addEventListener('click', () => {
            collectGroupImages(g).forEach(img => selectedSet.delete(imgKey(img)));
            updateBatchBar();
            render();
        });
        selWrap.appendChild(noneBtn);
        header.appendChild(selWrap);
    }

    // 提示词过长：提供「展开」+「复制」按钮；展开后可「收回」（仅提示词分组名）
    if (titleInfo.truncated) {
        const expand = doc.createElement('button');
        expand.className = 'np-img-group-expand';
        expand.textContent = '展开';
        let expanded = false;
        expand.addEventListener('click', () => {
            expanded = !expanded;
            // 展开时显示全名 + 数量（所有节点统一）
            const count = countGroupImages(g);
            title.textContent = `${expanded ? titleInfo.full : titleInfo.short} (${count})`;
            expand.textContent = expanded ? '收回' : '展开';
        });
        header.appendChild(expand);

        const copy = doc.createElement('button');
        copy.className = 'np-img-group-copy';
        copy.textContent = '复制';
        copy.addEventListener('click', async () => {
            // 非安全上下文（如 http://局域网IP 访问 ST）navigator.clipboard 为 undefined，
            // 直接 writeText 会抛 TypeError → 必须走 copyText 的 execCommand 兜底
            const ok = await copyText(titleInfo.full);
            copy.textContent = ok ? '已复制' : '复制失败';
            copy.classList.toggle('copied', ok);
            setTimeout(() => { copy.textContent = '复制'; copy.classList.remove('copied'); }, 1500);
        });
        header.appendChild(copy);
    }
    groupEl.appendChild(header);

    // 内容区（叶子=图片网格；中间=子分组）。分页只重建内容区，保留折叠态。
    const content = doc.createElement('div');
    content.className = 'np-img-group-content';

    const renderContent = () => {
        content.innerHTML = '';
        if (isLeaf) {
            // 叶子：组内分页（按图数）
            const total = g.images.length;
            const pages = Math.max(1, Math.ceil(total / NODE_IMAGES_PER_PAGE));
            // nodePageMap 存 0 表示「展开全部」；否则为页码（默认 1）
            // ⚠️ 必须用 has 判断而非 `|| 1`：0 是 falsy，`|| 1` 会把展开态吞掉导致永远无效
            let page = nodePageMap.has(myPath) ? nodePageMap.get(myPath) : 1;
            const expandedAll = page === 0;
            if (!expandedAll) {
                if (page > pages) page = pages;
                if (page < 1) page = 1;
            }
            const grid = doc.createElement('div');
            grid.className = 'np-img-grid';
            if (expandedAll) {
                // 展开全部：一次性渲染所有图
                g.images.forEach(img => grid.appendChild(buildImageCell(img, g.images)));
                content.appendChild(grid);
                const bar = buildNodePager(myPath, page, pages, renderContent, true);
                content.appendChild(bar);
            } else {
                const start = (page - 1) * NODE_IMAGES_PER_PAGE;
                const slice = g.images.slice(start, start + NODE_IMAGES_PER_PAGE);
                slice.forEach(img => grid.appendChild(buildImageCell(img, g.images)));
                content.appendChild(grid);
                if (pages > 1) {
                    content.appendChild(buildNodePager(myPath, page, pages, renderContent, false));
                }
            }
        } else {
            // 中间节点：组内分页（按子组数）
            const total = g.children.length;
            const pages = Math.max(1, Math.ceil(total / NODE_CHILDREN_PER_PAGE));
            let page = nodePageMap.get(myPath) || 1;
            if (page > pages) page = pages;
            if (page < 1) page = 1;
            const start = (page - 1) * NODE_CHILDREN_PER_PAGE;
            const slice = g.children.slice(start, start + NODE_CHILDREN_PER_PAGE);
            const sub = doc.createElement('div');
            sub.className = 'np-img-subgroups';
            slice.forEach(child => appendGroupNode(child, sub, depth + 1, myPath));
            content.appendChild(sub);
            if (pages > 1) {
                content.appendChild(buildNodePager(myPath, page, pages, renderContent));
            }
        }
    };

    renderContent();
    groupEl.appendChild(content);
    parent.appendChild(groupEl);
}

// 节点内分页控件（组内翻页：‹ 1/3 ›）
// expandedAll=true 时显示「收起分页」（回到分页态）；否则图超一页时显示「展开全部」。
function buildNodePager(pathKey, page, pages, onPage, expandedAll) {
    const wrap = doc.createElement('div');
    wrap.className = 'np-img-node-pager';

    if (expandedAll) {
        // 展开全部态：只提供「收起分页」
        const collapse = doc.createElement('button');
        collapse.className = 'np-img-node-page np-img-node-expandall';
        collapse.textContent = '收起分页';
        collapse.addEventListener('click', () => {
            nodePageMap.set(pathKey, 1); // 回到第一页
            onPage();
        });
        wrap.appendChild(collapse);
        return wrap;
    }

    const prev = doc.createElement('button');
    prev.className = 'np-img-node-page';
    prev.textContent = '‹';
    prev.disabled = page <= 1;
    prev.addEventListener('click', () => {
        nodePageMap.set(pathKey, Math.max(1, page - 1));
        onPage();
    });
    wrap.appendChild(prev);

    const label = doc.createElement('span');
    label.className = 'np-img-node-page-info';
    label.textContent = `${page}/${pages}`;
    wrap.appendChild(label);

    const next = doc.createElement('button');
    next.className = 'np-img-node-page';
    next.textContent = '›';
    next.disabled = page >= pages;
    next.addEventListener('click', () => {
        nodePageMap.set(pathKey, Math.min(pages, page + 1));
        onPage();
    });
    wrap.appendChild(next);

    // 图超一页时提供「展开全部」
    const expandBtn = doc.createElement('button');
    expandBtn.className = 'np-img-node-page np-img-node-expandall';
    expandBtn.textContent = '展开全部';
    expandBtn.addEventListener('click', () => {
        nodePageMap.set(pathKey, 0); // 0 = 展开全部
        onPage();
    });
    wrap.appendChild(expandBtn);

    return wrap;
}

// 统计组内图片总数（含子组递归）
function countGroupImages(g) {
    if (!g) return 0;
    if (g.children && g.children.length) {
        return g.children.reduce((n, c) => n + countGroupImages(c), 0);
    }
    return (g.images || []).length;
}

// 收集组内所有图片（含子组递归，管理模式全选用）
function collectGroupImages(g) {
    if (!g) return [];
    if (g.children && g.children.length) {
        return g.children.flatMap(c => collectGroupImages(c));
    }
    return g.images || [];
}

function buildImageCell(img, groupImages) {
    const cell = doc.createElement('div');
    cell.className = 'np-img-cell';
    const el = doc.createElement('div');
    el.className = 'np-img-thumb' + (img.isCurrent ? ' np-img-current' : '');
    el.title = img.isCurrent ? '当前选中图（智绘姬显示此图）' : '悬停可设为当前选中';
    const loading = doc.createElement('span');
    loading.textContent = '加载中…';
    el.appendChild(loading);

    // 收藏红心（左上角常显；管理模式时隐藏，避免与管理操作混在一起）
    const favBtn = buildFavBtn(img, false);
    favBtn.style.display = manageMode ? 'none' : 'block';
    el.appendChild(favBtn);

    // 管理模式勾选框（覆盖在缩略图左上角，红心隐藏后占据此位置；不随 src 异步重建）
    const check = doc.createElement('span');
    check.className = 'np-img-check';
    check.style.display = manageMode ? 'block' : 'none';
    check.textContent = '✓';
    check.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSelect(img);
        check.classList.toggle('checked', isSelected(img));
    });
    check.classList.toggle('checked', isSelected(img));
    el.appendChild(check);

    // 「设为当前选中」hover 快捷按钮（仅文生图有 md5 概念；非管理模式显示；当前选中图不显示）
    const isCcoreChatCell = Boolean(img?.source === 'ccore' && img.ccoreItem?.cat === 'ccore_chat');
    if (isCcoreChatCell && !manageMode && !img.isCurrent) {
        const curBtn = doc.createElement('span');
        curBtn.className = 'np-img-setcurrent';
        curBtn.textContent = '✓当前';
        curBtn.title = '设为该插槽当前显示版本';
        curBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setCcoreCurrentImage(img);
        });
        el.appendChild(curBtn);
    }
    const md5 = (img.chatMeta && img.chatMeta.md5) || '';
    if (currentCat === 'chat' && md5 && !manageMode && !img.isCurrent) {
        const curBtn = doc.createElement('span');
        curBtn.className = 'np-img-setcurrent';
        curBtn.textContent = '✓当前';
        curBtn.title = '设为当前选中（智绘姬将显示此图）';
        curBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            setCurrentImage(md5, img);
        });
        el.appendChild(curBtn);
    }

    const srcPromise = currentCat === 'chat'
        ? resolveImageSrc(img.entry)
        : resolveConfigImageSrc(img.imageId);
    (img?.source === 'ccore' ? Promise.resolve(ccoreImageUrlWithVersion(img.path)) : srcPromise).then(src => {
        if (!src) { loading.textContent = '读取失败'; return; }
        loading.remove();
        const im = doc.createElement('img');
        im.className = 'np-img-thumb-img';
        im.src = src;
        im.alt = img.title;
        const idx = groupImages.indexOf(img);
        im.addEventListener('click', () => {
            if (manageMode) {
                toggleSelect(img);
                check.classList.toggle('checked', isSelected(img));
            } else {
                openLightbox(groupImages, idx);
            }
        });
        el.appendChild(im);
        if (img.dup) el.appendChild(buildDupBadge(img.dup));
    }).catch(() => { loading.textContent = '读取失败'; });

    cell.appendChild(el);
    const cap = doc.createElement('div');
    cap.className = 'np-img-cap';
    cap.textContent = img.title;
    cell.appendChild(cap);
    return cell;
}

// 将某张文内图设为智绘姬「当前选中」：写回 jiuguanStorage[md5].index（按 date 排序后索引）。
// 复刻智绘姬 syncIndexToStorage 的定位：index 指向 date 升序数组的位置。
function setCurrentImage(md5, img) {
    try {
        const chatu8 = getChatu8();
        const storage = (chatu8 && chatu8.jiuguanStorage) || {};
        const entry = storage[md5];
        if (!entry || !Array.isArray(entry.images) || entry.images.length === 0) return;
        const sorted = entry.images
            .map((im, i) => ({ im, i, d: im.date || 0 }))
            .sort((a, b) => a.d - b.d);
        const idx = sorted.findIndex(x => x.im.uuid === img.entry.uuid);
        if (idx === -1) return;
        entry.index = idx;
        try { saveSettings(); } catch (e) { /* 忽略 */ }
        showToast(doc, '已设为当前选中', 'success');
        render(); // 重渲更新底框高亮
        // 同步 lightbox 内 _lbList 各 item 的 isCurrent（当前图按钮即时隐藏/出现）
        if (_lbList && _lbList.length > 0) {
            const curUuid = sorted[idx].im.uuid;
            _lbList.forEach(item => {
                if (item.chatMeta && item.chatMeta.md5 === md5) {
                    item.isCurrent = !!(item.entry && item.entry.uuid === curUuid);
                }
            });
            updateLightboxSetCurBtn();
        }
        // 阅读模式若打开，同步刷新（lightbox 设当前后阅读模式高亮也要更新）
        if (window.__refreshReadMode) window.__refreshReadMode();
    } catch (e) {
        errorLog('[图片管理] 设为当前选中失败:', e);
        showToast(doc, '设置失败', 'error');
    }
}

function render() {
    if (!doc) return;
    syncCcoreManagerToolbarUi();
    if (getMediaSource() === 'ccore') return renderCcoreManager();
    reloadChatScan(); // 同步聊天扫描结果（可能已被扫描按钮更新）
    const list = doc.getElementById('np-img-list');
    const empty = doc.getElementById('np-img-empty');
    if (!list) return;
    list.innerHTML = '';
    removePager();

    const pendingSet = new Map(); // Map<path, meta>（chat 视图收集待判定的文内图）
    _allGroups = getGroups(pendingSet);

    // 搜索过滤（分组名 / 提示词原文）
    if (searchTerm) {
        _allGroups = _allGroups.filter(g => g.label.toLowerCase().includes(searchTerm));
    }

    // 叶子组默认折叠判定：总叶子组数多时（层级深/数量大）未手动操作的叶子组默认收起
    let totalLeaf = 0;
    _allGroups.forEach(g => { totalLeaf += countLeafGroups(g); });
    _defaultCollapseLeaf = totalLeaf >= LEAF_COLLAPSE_THRESHOLD;

    if (_allGroups.length === 0) {
        if (empty) empty.style.display = 'block';
        return;
    }
    if (empty) empty.style.display = 'none';

    // 方案 D 分页：按累计图片数切页（不切断顶层节点）
    _pages = computePages();
    _totalPages = Math.max(1, _pages.length);
    if (_currentPage > _totalPages) _currentPage = _totalPages;
    if (_currentPage < 1) _currentPage = 1;

    const page = _pages[_currentPage - 1] || { start: 0, end: _allGroups.length };
    appendGroups(page.start, page.end);
    renderPager();

    // 后台识别角色/服装副本（先显示，异步补徽标，不阻塞）。
    // 无论当前在哪个分类都要构建索引（删除按钮需依赖就绪态解锁；角色/服装视图同样可删）。
    // 首次进入时 presetRefs 为 null（pendingSet 恒空），必须无条件触发构建，
    // 构建完成后统一 collectPendingAndCheck 重新扫描当前列表，否则徽标永远不会出现。
    ensurePresetRefs().then(() => {
        // chat：扫描当前列表出徽标；角色/服装：全量扫描（chatMetaByHash 完整才能出反向角标 + 反查分组）
        if (currentCat === 'chat') return collectPendingAndCheck();
        return ensureFullDupScan();
    }).finally(() => {
        syncDupContext();
        updateBatchBar();
        updateLightboxDeleteBtn();
    }).catch(() => { /* 失败不影响浏览 */ });
    syncDupContext();
}

// 在 presetRefs 已就绪的前提下，重新扫描当前分组的文内图：
// judgeChatImage 会写入 dupCache（size 不命中记 null）并把 size 疑似命中的收进 pending。
async function collectPendingAndCheck() {
    // 索引就绪后解锁删除按钮（无论当前在哪分类，collectPendingAndCheck 都会被调）
    const unlock = () => {
        updateBatchBar();
        updateLightboxDeleteBtn();
    };
    if (currentCat !== 'chat' || !presetRefs || presetRefs.length === 0) { unlock(); return; }
    const pending = new Map();
    for (const img of collectLeafImages(_allGroups)) {
        judgeChatImage(img, pending); // 包装对象含 chatMeta
    }
    if (pending.size > 0) await runDupCheck(pending);
    unlock();
}

// 顶部页码导航（一直存在：第一页/上一页/页码/下一页/最后一页）
function renderPager() {
    if (!doc) return;
    const top = doc.getElementById('np-img-pager-top');
    if (!top) return;
    top.innerHTML = '';
    if (_totalPages <= 1) return;

    const mk = (label, page, opts = {}) => {
        const b = doc.createElement('button');
        b.className = 'np-img-page' + (opts.active ? ' active' : '') + (opts.disabled ? ' disabled' : '');
        b.textContent = label;
        b.dataset.page = String(page); // 事件统一在容器级绑定
        return b;
    };

    const buildPager = () => {
        const pages = doc.createElement('div');
        pages.className = 'np-img-pager-pages';

        pages.appendChild(mk('«', 1, { disabled: _currentPage === 1 }));
        pages.appendChild(mk('‹', _currentPage - 1, { disabled: _currentPage === 1 }));

        // 页码窗口：按容器实际宽度动态估算可显示的页码数（撑满整行；info 固定右侧）
        const pageW = 36;  // 紧凑按钮约 30px + gap 4px
        const arrowsW = pageW * 4; // « ‹ › » 四个箭头
        const infoW = 140; // 右侧 info「第 x/y 页 · 共 z 组」预留
        const boxW = top.getBoundingClientRect ? top.getBoundingClientRect().width : 0;
        const usableW = boxW > arrowsW + pageW + infoW ? boxW - arrowsW - infoW : 260;
        let win = Math.max(1, Math.floor(usableW / pageW)); // 当前页两侧各显示 win 个
        win = Math.min(win, Math.ceil(_totalPages / 2));
        const from = Math.max(1, _currentPage - win);
        const to = Math.min(_totalPages, _currentPage + win);
        if (from > 1) {
            pages.appendChild(mk('1', 1));
            if (from > 2) {
                const dot = doc.createElement('span');
                dot.className = 'np-img-page-dot';
                dot.textContent = '…';
                pages.appendChild(dot);
            }
        }
        for (let p = from; p <= to; p++) {
            pages.appendChild(mk(String(p), p, { active: p === _currentPage }));
        }
        if (to < _totalPages) {
            if (to < _totalPages - 1) {
                const dot = doc.createElement('span');
                dot.className = 'np-img-page-dot';
                dot.textContent = '…';
                pages.appendChild(dot);
            }
            pages.appendChild(mk(String(_totalPages), _totalPages));
        }

        pages.appendChild(mk('›', _currentPage + 1, { disabled: _currentPage === _totalPages }));
        pages.appendChild(mk('»', _totalPages, { disabled: _currentPage === _totalPages }));

        // 容器级事件委托：点击页码翻页
        pages.addEventListener('click', (e) => {
            const btn = e.target.closest('.np-img-page');
            if (!btn || btn.classList.contains('disabled') || btn.classList.contains('active')) return;
            const p = Number(btn.dataset.page);
            if (!isNaN(p)) { _currentPage = p; render(); }
        });

        return pages;
    };

    // 方案 A：统计总叶子组数（递归所有顶层节点）
    let totalLeaf = 0;
    _allGroups.forEach(g => { totalLeaf += countLeafGroups(g); });

    top.appendChild(buildPager());
    const info = doc.createElement('span');
    info.className = 'np-img-page-info';
    info.textContent = `第 ${_currentPage}/${_totalPages} 页 · 共 ${totalLeaf} 组`;
    top.appendChild(info);
}

function removePager() {
    if (!doc) return;
    const top = doc.getElementById('np-img-pager-top');
    const bottom = doc.getElementById('np-img-pager-bottom');
    if (top) top.innerHTML = '';
    if (bottom) bottom.innerHTML = '';
}

/* ============ lightbox（组内左右切图 + 下载原图） ============ */

// 当前 lightbox 状态：所属分组的所有图片对象 + 当前索引
let _lbList = [];
let _lbIndex = 0;
let _lbSession = 0; // 会话计数器：切图/关闭时自增，丢弃迟到的异步渲染
let _lbDetailsOpen = false;

function setLightboxDetailsOpen(open) {
    _lbDetailsOpen = Boolean(open);
    const box = doc?.getElementById('np-lightbox');
    if (box) box.classList.toggle('is-details-open', _lbDetailsOpen);
    const moreBtn = doc?.getElementById('np-lightbox-more');
    if (moreBtn) {
        moreBtn.classList.toggle('is-active', _lbDetailsOpen);
        moreBtn.setAttribute('aria-expanded', _lbDetailsOpen ? 'true' : 'false');
        moreBtn.textContent = _lbDetailsOpen ? 'ℹ 收起信息' : 'ℹ 更多信息';
        moreBtn.title = _lbDetailsOpen ? '收起详细信息' : '显示更多图片信息';
    }
}

function openLightbox(groupImages, index) {
    if (!doc || !Array.isArray(groupImages) || !groupImages.length) return;
    _lbList = groupImages;
    _lbIndex = Math.max(0, Math.min(index, groupImages.length - 1));
    const box = doc.getElementById('np-lightbox');
    if (!box) return;
    box.style.display = 'flex';
    box.classList.remove('is-controls-open');
    setLightboxDetailsOpen(false);
    renderLightbox();
    updateLightboxNav();
    updateLightboxDeleteBtn();
    updateLightboxSetCurBtn();
    // 恢复删除/下载按钮显示（收藏 tab 打开时可能隐藏过）
    const delBtn = doc.getElementById('np-lightbox-delete');
    const dlBtn = doc.getElementById('np-lightbox-download');
    if (delBtn) delBtn.style.display = '';
    if (dlBtn) dlBtn.style.display = '';
    box.focus(); // 让键盘左右切图/ESC 生效
}

// lightbox 删除按钮：反向索引未就绪时置灰
function updateLightboxDeleteBtn() {
    if (!doc) return;
    const item = _lbList[_lbIndex];
    if (getMediaSource() === 'ccore' || item?.source === 'ccore') {
        const btn = doc.getElementById('np-lightbox-delete');
        if (!btn) return;
        const cat = item?.ccoreItem?.cat;
        const canDel = cat === 'ccore_chat' || cat === 'ccore_archive' || cat === 'ccore_orphan';
        btn.disabled = !canDel;
        btn.title = cat === 'ccore_archive'
            ? '删除这张归档图片'
            : (cat === 'ccore_orphan'
                ? '删除这张孤立图片'
                : (canDel ? '删除这张正文插图' : '角色头像 / 服装图 / 画风预览请前往对应管理页删除'));
        return;
    }
    const btn = doc.getElementById('np-lightbox-delete');
    if (!btn) return;
    const ready = isDeleteReady();
    btn.disabled = !ready;
    btn.title = ready ? '删除这张图片' : '副本识别中，完成前不可删除';
}

// lightbox「设为当前选中」按钮：仅文内图（有 md5）且非当前选中图时显示；角色/服装/收藏 tab 隐藏
function updateLightboxSetCurBtn() {
    if (!doc) return;
    const btn = doc.getElementById('np-lightbox-setcurrent');
    if (!btn) return;
    const item = _lbList[_lbIndex];
    const md5 = (item && item.chatMeta && item.chatMeta.md5) || '';
    const isCcoreChat = Boolean(item?.ccoreItem?.cat === 'ccore_chat');
    btn.style.display = ((md5 || isCcoreChat) && !item.isCurrent) ? '' : 'none';
}

// 渲染当前索引的图片（异步取 src；防止切图竞态：用会话计数器守卫）
async function renderLightbox() {
    if (!doc) return;
    const img = doc.getElementById('np-lightbox-img');
    const info = doc.getElementById('np-lightbox-info');
    const detailContent = doc.getElementById('np-lightbox-detail-content');
    if (!img || !info) return;
    const item = _lbList[_lbIndex];
    if (!item) return;
    const session = ++_lbSession;
    img.src = '';
    img.alt = '加载中…';

    const cc = item.ccoreItem && typeof item.ccoreItem === 'object' ? item.ccoreItem : {};
    const cat = String(cc.cat || '');
    const slotText = String(cc.slotId || '').trim();

    let presetRaw = '';
    let hasPresetInfo = false;
    if (Object.prototype.hasOwnProperty.call(cc, 'presetId')) {
        presetRaw = String(cc.presetId || '').trim();
        hasPresetInfo = Boolean(presetRaw) || cat === 'ccore_chat';
    }
    if (!hasPresetInfo && item.meta && Object.prototype.hasOwnProperty.call(item.meta, 'yushe')) {
        presetRaw = String(item.meta.yushe || '').trim();
        hasPresetInfo = Boolean(presetRaw) || cat === 'ccore_chat';
    }
    const presetLabel = hasPresetInfo ? resolvePresetDisplayLabel(presetRaw) : '';

    const seedRaw = item.meta?.seed !== undefined ? item.meta.seed : cc.seed;
    const hasSeed = seedRaw !== undefined && seedRaw !== null && seedRaw !== '' && Number.isFinite(Number(seedRaw));
    const showsSeed = hasSeed || cat === 'ccore_chat' || Boolean(item.meta && Object.prototype.hasOwnProperty.call(item.meta, 'seed'));
    const seedText = showsSeed ? `Seed: ${hasSeed ? seedRaw : '未知'}` : '';

    // 顶部精简信息（hover 显示），与正文/番外灯箱一致
    const summary = [];
    if (slotText) summary.push(`<span>槽位 ${escapeHtml(slotText)}</span>`);
    else if (item.title) summary.push(`<span>${escapeHtml(item.title)}</span>`);
    if (presetLabel) summary.push(`<span>预设：${escapeHtml(presetLabel)}</span>`);
    if (seedText) summary.push(`<span>${escapeHtml(seedText)}</span>`);
    summary.push('<span id="np-lb-size"></span>');
    info.innerHTML = summary.join('');

    const counterEl = doc.getElementById('np-lightbox-counter');
    if (counterEl) counterEl.textContent = `${_lbIndex + 1} / ${_lbList.length}`;

    // 更多信息面板（点击「更多信息」展开）
    if (detailContent) {
        let detailHtml = `<div class="ccore-lb-details-title">${escapeHtml(item.title || '图片信息')}</div>`;
        if (item.path) detailHtml += `<div class="ccore-lb-details-file">${escapeHtml(item.path)}</div>`;
        const catLabelMap = {
            ccore_chat: '文生图', ccore_char: '角色头像', ccore_outfit: '服装预览',
            ccore_outfit_tryon: '服装试穿', ccore_preset: '画风预览',
            ccore_archive: '归档图片', ccore_orphan: '孤立图片',
        };
        const addRow = (label, val) => {
            if (val === undefined || val === null || String(val).trim() === '') return;
            detailHtml += `<div class="ccore-lb-details-row"><b>${escapeHtml(label)}：</b>${escapeHtml(String(val))}</div>`;
        };
        addRow('类型', catLabelMap[cat] || '');
        addRow('槽位', slotText);
        addRow('角色', cc.charName || '');
        addRow('聊天', cc.chatName || '');
        addRow('服装', cc.outfitName || '');
        addRow('预设', presetLabel);
        addRow('提示词', item.meta?.resolvedPrompt || cc.promptSummary || '');
        addRow('后端', item.meta?.backend || '');
        addRow('模型', item.meta?.model || '');
        if (showsSeed) addRow('Seed', hasSeed ? seedRaw : '未知');
        if (item.dup) {
            const srcLabel = item.dup.source === 'character' ? '角色副本'
                : item.dup.source === 'outfit' ? '服装副本'
                : '文生图副本';
            addRow('副本', `${srcLabel} · ${item.dup.name || ''}`);
        }
        detailHtml += '<div class="ccore-lb-details-row"><b>尺寸：</b><span id="np-lb-detail-size">读取中…</span></div>';
        detailContent.innerHTML = detailHtml;
    }

    let src = null;
    if (item.source === 'ccore' && item.path) {
        src = ccoreImageUrlWithVersion(item.path);
    } else if (item.entry) {
        // 文内图（图片管理）
        src = await resolveImageSrc(item.entry);
    } else if (item.imageId) {
        // 角色/服装图（图片管理）
        src = await resolveConfigImageSrc(item.imageId);
    } else if (item.path) {
        // 纯 path 项（收藏 tab 等）：直接 fetch
        try {
            const res = await fetch(toFetchUrl(item.path) || item.path, { headers: getRequestHeaders() });
            if (res.ok) src = URL.createObjectURL(await res.blob());
        } catch (e) { /* 读取失败 */ }
    }
    if (session !== _lbSession) return; // 会话已变（切图/关闭），丢弃晚到结果
    if (!src) {
        img.alt = '读取失败';
        const detailSizeEl = doc.getElementById('np-lb-detail-size');
        if (detailSizeEl) detailSizeEl.textContent = '读取失败';
        return;
    }
    img.onload = () => {
        if (session !== _lbSession) return;
        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        if (!w || !h) return;
        const sizeLabel = `${w}×${h}`;
        const sizeEl = doc.getElementById('np-lb-size');
        if (sizeEl) sizeEl.textContent = `尺寸 ${sizeLabel}`;
        const detailSizeEl = doc.getElementById('np-lb-detail-size');
        if (detailSizeEl) detailSizeEl.textContent = sizeLabel;
    };
    img.onerror = () => {
        if (session !== _lbSession) return;
        img.alt = '读取失败';
        const detailSizeEl = doc.getElementById('np-lb-detail-size');
        if (detailSizeEl) detailSizeEl.textContent = '读取失败';
    };
    img.src = src;
    img.alt = item.title;
    updateLightboxFav();
    updateLightboxSetCurBtn();
}

// 另存的新图继承原图关系与索引（聊天槽位 / 角色头像库 / 服装预览库 / 服装试穿映射）
async function inheritEditedImageRelations(item, res) {
    const newPath = normalizeMediaPath(res?.path || '');
    if (!item || !newPath) return false;
    const cc = item.ccoreItem && typeof item.ccoreItem === 'object' ? item.ccoreItem : {};
    const cat = String(cc.cat || item.ccoreCat || '');
    const newImageId = String(res?.imageId || '').trim()
        || newPath.split('/').pop().replace(/\.[^.]+$/, '');
    const seed = (Number.isInteger(res?.seed) && res.seed >= 0) ? res.seed : null;
    const createdAt = Date.now();

    if (cat === 'ccore_chat') {
        const ctx = getStContextForManager();
        const curChar = String(ctx?.characters?.[ctx?.characterId]?.name || ctx?.name2 || '').trim();
        const curChat = String(ctx?.chatId || '').trim();
        const recCharName = String(cc.charName || item.charName || '').trim();
        const recChatName = String(cc.chatName || item.chatName || '').trim();
        const sameChat = (!recCharName || recCharName === curChar) && (!recChatName || recChatName === curChat);
        const mesId = Number(cc.mesId ?? item.mesId);
        const slotId = String(cc.slotId ?? item.slotId ?? '').trim();
        if (!sameChat || !Number.isFinite(mesId) || !slotId) return false;
        const outerSwipeId = cc.outerSwipeId ?? item.outerSwipeId ?? 0;
        const planSwipeId = cc.planSwipeId ?? item.planSwipeId ?? 0;
        const effectivePresetId = String(res?.presetId || cc.presetId || item.meta?.yushe || '').trim();
        const imageRecord = { imageId: newImageId, path: newPath, seed, createdAt, ...(effectivePresetId ? { presetId: effectivePresetId } : {}) };
        const extraGenName = String(cc.extraGenName || item.extraGenName || '').trim();
        let written = false;
        if (extraGenName) {
            written = appendImageToExtraSlot(
                mesId,
                extraGenName,
                outerSwipeId,
                cc.extraVersionId ?? item.extraVersionId ?? null,
                planSwipeId,
                slotId,
                imageRecord,
            );
        } else {
            written = appendImageToSlot(mesId, outerSwipeId, planSwipeId, slotId, imageRecord);
        }
        if (!written) return false;
        try {
            recordIndexedImage({
                path: newPath,
                charName: curChar,
                chatName: curChat,
                mesId,
                outerSwipeId,
                planSwipeId,
                slotId,
                slotIndex: Number(cc.slotIndex) || 0,
                imageId: newImageId,
                extraGenName,
                ...(extraGenName ? { extraVersionId: cc.extraVersionId ?? item.extraVersionId ?? null } : {}),
                promptSummary: String(cc.promptSummary || item.meta?.resolvedPrompt || '').trim(),
                presetId: String(res?.presetId || cc.presetId || item.meta?.yushe || '').trim(),
                seed,
                createdAt,
                isActive: true,
                speaker: String(cc.speaker || curChar || '').trim(),
            });
        } catch { /* 忽略索引异常 */ }
        try { renderInlineImagesForMessage(mesId); } catch { /* 忽略 */ }
        return true;
    }

    if (cat === 'ccore_char') {
        const charId = String(cc.charId || '').trim();
        if (!charId) return false;
        await charStoreReady();
        let changed = false;
        mutateImageCharacterStore((store) => {
            const ch = (store.characters || []).find(c => c && c.id === charId);
            if (!ch) return false;
            const list = Array.isArray(ch.avatarPaths) ? [...ch.avatarPaths] : [];
            if (ch.avatarPath && !list.includes(ch.avatarPath)) list.unshift(ch.avatarPath);
            if (!list.includes(newPath)) list.push(newPath);
            ch.avatarPaths = list;
            if (!ch.avatarPath) ch.avatarPath = newPath;
            const inheritedPreset = String(res?.presetId || cc.presetId || '').trim();
            if (inheritedPreset) {
                ch.avatarPresetMap = {
                    ...(ch.avatarPresetMap && typeof ch.avatarPresetMap === 'object' ? ch.avatarPresetMap : {}),
                    [newPath]: inheritedPreset,
                };
                setIndexedImageAssetMeta(newPath, { presetId: inheritedPreset });
            }
            changed = true;
            return true;
        });
        if (changed) await saveImageCharacterStoreNow();
        return changed;
    }

    if (cat === 'ccore_outfit' || cat === 'ccore_outfit_tryon') {
        const outfitId = String(cc.outfitId || '').trim();
        if (!outfitId) return false;
        const tryOnCharId = String(cc.tryOnCharId || cc.charId || '').trim();
        await outfitStoreReady();
        let changed = false;
        mutateImageOutfitStore((store) => {
            const outfit = (store.outfits || []).find(o => o && o.id === outfitId);
            if (!outfit) return false;
            const list = Array.isArray(outfit.previewPaths) ? [...outfit.previewPaths] : [];
            if (outfit.previewPath && !list.includes(outfit.previewPath)) list.unshift(outfit.previewPath);
            if (!list.includes(newPath)) list.push(newPath);
            outfit.previewPaths = list;
            if (!outfit.previewPath) outfit.previewPath = newPath;
            if (tryOnCharId) {
                outfit.previewCharMap = {
                    ...(outfit.previewCharMap && typeof outfit.previewCharMap === 'object' ? outfit.previewCharMap : {}),
                    [newPath]: tryOnCharId,
                };
            }
            const inheritedPreset = String(res?.presetId || cc.presetId || '').trim();
            if (inheritedPreset) {
                outfit.previewPresetMap = {
                    ...(outfit.previewPresetMap && typeof outfit.previewPresetMap === 'object' ? outfit.previewPresetMap : {}),
                    [newPath]: inheritedPreset,
                };
                setIndexedImageAssetMeta(newPath, { presetId: inheritedPreset });
            }
            changed = true;
            return true;
        });
        if (changed) await saveImageOutfitStoreNow();
        return changed;
    }

    return false;
}

// 读取工作台图片条目记录的预设引用（单点收口：assetMeta/items/archived > ccoreItem.presetId > meta.yushe）
function getLightboxItemPresetRef(item) {
    const cc = item?.ccoreItem && typeof item.ccoreItem === 'object' ? item.ccoreItem : {};
    const ccPreset = Object.prototype.hasOwnProperty.call(cc, 'presetId') ? String(cc.presetId || '').trim() : '';
    const rawPath = item?.path || cc?.path || '';
    return resolveImageEffectivePresetId({
        image: { presetId: ccPreset, yushe: item?.meta?.yushe },
        path: rawPath,
    });
}

// 编辑弹窗顶栏的短标签：不把长提示词塞进顶栏，避免换行
function getLightboxItemShortLabel(item, sourcePath) {
    const cc = item?.ccoreItem && typeof item.ccoreItem === 'object' ? item.ccoreItem : {};
    const cat = String(cc.cat || item?.ccoreCat || '');
    const slotId = String(cc.slotId || '').trim();
    if (slotId) return `槽位 ${slotId}`;
    if (cat === 'ccore_char') return '角色头像';
    if (cat === 'ccore_outfit' || cat === 'ccore_outfit_tryon') return '服装预览';
    if (cat === 'ccore_preset') return '画风预览';
    return String(sourcePath || '').split('/').pop() || String(item?.title || '').trim() || '图片';
}

// 打开共享图片编辑弹窗（局部重绘 / 表情差分）
async function openLightboxTransformDialog(mode = 'inpaint') {
    if (!doc) return;
    const item = _lbList[_lbIndex];
    if (!item) return;
    const sourcePath = item.path || item.ccoreItem?.path || '';
    const imgEl = doc.getElementById('np-lightbox-img');
    const sourceSrc = (!sourcePath && imgEl?.src) ? imgEl.src : '';
    if (!sourcePath && !sourceSrc) {
        showToast(doc, '当前图片没有可读取的来源，无法编辑', 'error');
        return;
    }
    openImageTransformDialog(doc, {
        initialMode: mode,
        theme: 'iframe',
        title: '图片编辑',
        source: {
            path: sourcePath,
            src: sourceSrc,
            label: getLightboxItemShortLabel(item, sourcePath),
            presetId: getLightboxItemPresetRef(item),
        },
        onSaved: async (res) => {
            if (res.mode === 'replace') {
                const replacedPath = res.path || sourcePath;
                const normPath = normalizeMediaPath(replacedPath);
                replacedImageVersions.set(normPath, String(Date.now()));
                invalidateImageCachesAfterReplace(replacedPath);
                if (!item.path && replacedPath) item.path = replacedPath;
                if (normPath && (res.presetId || (Number.isInteger(res.seed) && res.seed >= 0))) {
                    const metaPatch = {};
                    if (res.presetId) metaPatch.presetId = res.presetId;
                    if (Number.isInteger(res.seed) && res.seed >= 0) metaPatch.seed = res.seed;
                    setIndexedImageAssetMeta(normPath, metaPatch);
                }
                // 正文配图替换后若带回了新 seed / presetId，同步更新当前聊天对应槽位的图片记录
                const cc = item.ccoreItem || {};
                if (cc.cat === 'ccore_chat' && ((Number.isInteger(res.seed) && res.seed >= 0) || res.presetId)) {
                    try {
                        const ctx = getStContextForManager();
                        const curChar = String(ctx?.characters?.[ctx?.characterId]?.name || ctx?.name2 || '').trim();
                        const curChat = String(ctx?.chatId || '').trim();
                        const recCharName = String(cc.charName || '').trim();
                        const recChatName = String(cc.chatName || '').trim();
                        const sameChat = (!recCharName || recCharName === curChar) && (!recChatName || recChatName === curChat);
                        const mesId = Number(cc.mesId);
                        const slotId = String(cc.slotId || '').trim();
                        if (sameChat && Number.isFinite(mesId) && slotId) {
                            updateSlotInPlan(mesId, cc.outerSwipeId ?? 0, cc.planSwipeId ?? 0, slotId, (slot) => {
                                const list = Array.isArray(slot.images) ? slot.images : [];
                                const rec = list.find(im => im && (normalizeMediaPath(im.path) === normalizeMediaPath(replacedPath)
                                    || im.imageId === cc.imageId));
                                if (!rec) return false;
                                if (Number.isInteger(res.seed) && res.seed >= 0) rec.seed = res.seed;
                                if (res.presetId) rec.presetId = res.presetId;
                                return slot;
                            });
                            try { renderInlineImagesForMessage(mesId); } catch { /* 忽略 */ }
                        }
                    } catch { /* 忽略 */ }
                }
                try { render(); } catch { /* 忽略 */ }
                try { await renderLightbox(); } catch { /* 忽略 */ }
                try { window.__refreshReadMode?.(); } catch { /* 忽略 */ }
            } else if (res.mode === 'new') {
                let inherited = false;
                try {
                    inherited = await inheritEditedImageRelations(item, res);
                } catch (err) {
                    errorLog('[图片管理] 继承原图关系失败:', err);
                }
                if (!inherited) {
                    // 无法挂到具体资产关系时登记到「归档图片」，确保新图仍可在工作台找到
                    try {
                        recordArchivedImage({
                            path: res.path,
                            label: `图片编辑 · ${res.transformKind === 'emotion' ? '表情差分' : '局部重绘'}${item.title ? ` · ${item.title}` : ''}`,
                            prompt: String(item?.meta?.resolvedPrompt || '').trim(),
                            source: 'edit',
                            category: 'chat',
                            yushe: String(item?.meta?.yushe || '').trim(),
                            createdAt: Date.now(),
                        });
                    } catch { /* 忽略归档登记失败 */ }
                }
                _orphanScanCache = null;
                try { render(); } catch { /* 忽略 */ }
                try { window.__refreshReadMode?.(); } catch { /* 忽略 */ }
            }
        },
    });
}

// 同步 lightbox 红心状态（当前查看的图是否已收藏）
function updateLightboxFav() {
    if (!doc) return;
    const btn = doc.getElementById('np-lightbox-fav');
    const item = _lbList[_lbIndex];
    if (!btn || !item) return;
    const on = isFavorited(item);
    btn.textContent = on ? '♥' : '♡';
    btn.classList.toggle('on', on);
    btn.title = on ? '取消收藏' : '收藏';
}

function updateLightboxNav() {
    if (!doc) return;
    const prev = doc.getElementById('np-lightbox-prev');
    const next = doc.getElementById('np-lightbox-next');
    if (prev) prev.disabled = _lbIndex <= 0;
    if (next) next.disabled = _lbIndex >= _lbList.length - 1;
}

function stepLightbox(dir) {
    const next = _lbIndex + dir;
    if (next < 0 || next >= _lbList.length) return;
    _lbIndex = next;
    renderLightbox();
    updateLightboxNav();
}

// 下载当前图片的原图（服务器原文件，优先用 path；无 path 用当前 blob/src）
async function downloadLightboxImage() {
    if (!doc) return;
    const item = _lbList[_lbIndex];
    if (!item) return;
    const img = doc.getElementById('np-lightbox-img');
    let blob = null;
    let filename = '';
    // 优先：按 path 重新 fetch 服务器原图（带鉴权头）
    if (item.path) {
        try {
            const res = await fetch(toFetchUrl(item.path) || item.path, { headers: getRequestHeaders() });
            if (res.ok) {
                blob = await res.blob();
                filename = item.path.split('/').pop() || '';
            }
        } catch (e) { /* 回退当前显示图 */ }
    }
    // 回退：当前已渲染的 blob/src（IndexedDB 或 objectURL）
    if (!blob && img && img.src) {
        try {
            const res = await fetch(img.src);
            if (res.ok) blob = await res.blob();
        } catch (e) { /* 忽略 */ }
    }
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename || `${item.title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'image'}.png`;
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function closeLightbox() {
    if (!doc) return;
    _lbSession++; // 使在途异步渲染失效
    const box = doc.getElementById('np-lightbox');
    const img = doc.getElementById('np-lightbox-img');
    if (box) {
        box.style.display = 'none';
        box.classList.remove('is-controls-open');
    }
    setLightboxDetailsOpen(false);
    if (img) img.src = '';
    _lbList = [];
    _lbIndex = 0;
}

// 副本徽标（双向：文内视图显示角色/服装副本；角色/服装视图显示文生图副本）
function buildDupBadge(dup) {
    const badge = doc.createElement('span');
    badge.className = 'np-img-dup-badge';
    if (dup.source === 'character') {
        badge.textContent = '👤';
        badge.title = `角色预设「${dup.name}」的副本`;
    } else if (dup.source === 'outfit') {
        badge.textContent = '👗';
        badge.title = `服装预设「${dup.name}」的副本`;
    } else {
        badge.textContent = '💬';
        badge.title = `文生图中也有此图（${dup.name}）`;
    }
    return badge;
}

function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// 复制文本：优先 navigator.clipboard（仅安全上下文可用），不可用/失败时回退
// execCommand('copy')（临时 textarea + select）。与预设管理/解析页的复制兜底一致。
function copyText(text) {
    return new Promise(resolve => {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text)
                .then(() => resolve(true))
                .catch(() => resolve(fallbackCopy(text)));
        } else {
            resolve(fallbackCopy(text));
        }
    });
}

function fallbackCopy(text) {
    try {
        const ta = doc.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        ta.focus();
        ta.select();
        const ok = doc.execCommand('copy');
        ta.remove();
        return ok;
    } catch (e) {
        errorLog('[图片管理] 复制失败:', e);
        return false;
    }
}

/* ============ 事件绑定 ============ */

// 切换分类/子分组/搜索时回到第一页（页码点击的 render 不重置）
function reloadFirstPage() {
    _currentPage = 1;
    nodePageMap.clear(); // 分组结构变化 → 组内分页状态失效
    collapseMap.clear(); // 折叠态同样失效
    render();
}

// 全局「全部折叠/全部展开」：递归收集 _allGroups 所有叶子组 pathKey 并设置折叠态。
// 单层分组时顶层即叶子（同样生效）；多层时覆盖所有层叶子。
function toggleAllCollapse(collapseValue) {
    const collect = (nodes, path) => {
        (nodes || []).forEach(n => {
            const p = path ? `${path}::${n.key || n.label || 'node'}` : (n.key || n.label || 'node');
            if (n.children && n.children.length) {
                collect(n.children, p);
            } else {
                collapseMap.set(p, collapseValue);
            }
        });
    };
    collect(_allGroups, '');
    render();
}

// 叠加维度 toggle 时保持当前页（不清页码；组内分页/折叠状态因结构变化失效）
function renderKeepPage() {
    nodePageMap.clear();
    collapseMap.clear();
    render();
}

function bindControls() {
    if (!doc) return;
    // 大类切换（下拉按钮：文生图/角色图/服装图 合并为一个入口，省顶栏空间）
    const CATS = [
        { cat: 'chat', label: '文生图' },
        { cat: 'character', label: '角色图' },
        { cat: 'outfit', label: '服装图' },
        { cat: 'outfit_tryon', label: '服装试穿', ccoreOnly: true },
        { cat: 'preset', label: '画风预览', ccoreOnly: true },
        { cat: 'archive', label: '归档图片', ccoreOnly: true },
        { cat: 'orphan', label: '孤立图片', ccoreOnly: true },
    ];
    const catBtn = doc.getElementById('np-img-cat-btn');
    const catLabel = doc.getElementById('np-img-cat-label');
    const syncCatLabel = () => {
        if (catLabel) {
            if (getMediaSource() === 'ccore') {
                catLabel.textContent = getCcoreCatLabel(currentCat);
            } else {
                const cur = CATS.find(c => c.cat === currentCat);
                catLabel.textContent = cur ? cur.label : '文生图';
            }
        }
    };
    const syncSubVisibility = () => {
        syncCcoreManagerToolbarUi();
        if (getMediaSource() === 'ccore') return;
        const sub = doc.getElementById('np-img-sub');
        if (!sub) return;
        // chat 显示 chat 组；角色/服装显示 presetcat 组（分隔线一起显示）
        const chatGroup = sub.querySelector('.np-img-sub-group[data-for="chat"]');
        const presetGroup = sub.querySelector('.np-img-sub-group[data-for="presetcat"]');
        if (chatGroup) chatGroup.style.display = (currentCat === 'chat') ? 'inline-flex' : 'none';
        if (presetGroup) presetGroup.style.display = (currentCat === 'character' || currentCat === 'outfit') ? 'inline-flex' : 'none';
        // 「只看当前选中」开关显隐跟随（仅 chat + 按提示词激活）
        const onlyCur = doc.getElementById('np-img-only-current');
        if (onlyCur && typeof onlyCur._npSync === 'function') onlyCur._npSync();
    };
    let catMenu = null;
    const closeCatMenu = () => {
        if (catMenu && catMenu.parentNode) catMenu.parentNode.removeChild(catMenu);
        catMenu = null;
        doc.removeEventListener('click', onCatDocClick, true);
    };
    const onCatDocClick = (e) => {
        if (catMenu && !catMenu.contains(e.target) && e.target !== catBtn && !catBtn.contains(e.target)) closeCatMenu();
    };
    if (catBtn) {
        catBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (catMenu) { closeCatMenu(); return; }
            const rect = catBtn.getBoundingClientRect();
            catMenu = doc.createElement('div');
            catMenu.className = 'np-img-cat-menu';
            catMenu.style.position = 'absolute';
            catMenu.style.zIndex = '60';
            catMenu.style.minWidth = '120px';
            catMenu.style.background = 'var(--bg-card, #fff)';
            catMenu.style.border = '1px solid var(--border-color, rgba(128,128,128,0.25))';
            catMenu.style.borderRadius = '6px';
            catMenu.style.boxShadow = '0 8px 24px rgba(0,0,0,0.18)';
            catMenu.style.padding = '4px';
            catMenu.style.top = `${rect.bottom + 4}px`;
            catMenu.style.left = `${rect.left}px`;
            CATS.filter(c => !c.ccoreOnly || getMediaSource() === 'ccore').forEach(c => {
                const item = doc.createElement('div');
                item.className = 'np-img-cat-menu-item' + (c.cat === currentCat ? ' active' : '');
                item.textContent = getMediaSource() === 'ccore' ? getCcoreCatLabel(c.cat) : c.label;
                item.style.padding = '7px 12px';
                item.style.cursor = 'pointer';
                item.style.borderRadius = '4px';
                item.style.fontSize = '13px';
                item.style.color = 'var(--text-primary, #222)';
                if (c.cat === currentCat) {
                    item.style.background = 'var(--accent-color, #2563eb)';
                    item.style.color = '#fff';
                }
                item.addEventListener('mouseenter', () => {
                    if (c.cat !== currentCat) item.style.background = 'var(--bg-hover, #f3f4f6)';
                });
                item.addEventListener('mouseleave', () => {
                    if (c.cat !== currentCat) item.style.background = 'transparent';
                });
                item.addEventListener('click', (ev) => {
                    ev.stopPropagation();
                    currentCat = c.cat;
                    syncCatLabel();
                    syncSubVisibility();
                    closeCatMenu();
                    reloadFirstPage();
                });
                catMenu.appendChild(item);
            });
            doc.body.appendChild(catMenu);
            setTimeout(() => doc.addEventListener('click', onCatDocClick, true), 0);
        });
    }
    syncCatLabel();

    // 文内生图子分组：按提示词/按预设/按角色 全部可叠加 toggle（localStorage 持久化）
    // 排除「只看当前选中」开关（无 data-group，不属于维度叠加）
    const chatSubBtns = doc.querySelectorAll('.np-img-sub-group[data-for="chat"] .np-img-sub-btn[data-group]');
    const syncChatToggle = () => {
        chatSubBtns.forEach(b => b.classList.toggle('active', chatGroupDims.has(b.getAttribute('data-group'))));
    };
    chatSubBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const dim = btn.getAttribute('data-group');
            if (chatGroupDims.has(dim)) chatGroupDims.delete(dim);
            else chatGroupDims.add(dim);
            persistChatGroupDims();
            syncChatToggle();
            // 维度变化影响「只看当前选中」开关显隐
            const onlyCur = doc.getElementById('np-img-only-current');
            if (onlyCur && typeof onlyCur._npSync === 'function') onlyCur._npSync();
            renderKeepPage(); // 叠加 toggle 保持当前页（不跳回第一页）
        });
    });
    syncChatToggle();

    // 「只看当前选中」开关：仅文生图 + 按提示词维度激活时显示/生效
    const onlyCurrentBtn = doc.getElementById('np-img-only-current');
    if (onlyCurrentBtn) {
        const syncOnlyCurrent = () => {
            const visible = currentCat === 'chat' && (getMediaSource() === 'ccore' || chatGroupDims.has('prompt'));
            onlyCurrentBtn.style.display = visible ? '' : 'none';
            onlyCurrentBtn.classList.toggle('active', visible && chatOnlyCurrent);
            onlyCurrentBtn.disabled = !visible;
        };
        onlyCurrentBtn.addEventListener('click', () => {
            chatOnlyCurrent = !chatOnlyCurrent;
            persistChatOnlyCurrent();
            syncOnlyCurrent();
            renderKeepPage();
        });
        onlyCurrentBtn._npSync = syncOnlyCurrent;
        syncOnlyCurrent();
    }

    // 角色/服装子分组（按提示词/按预设，可叠加 toggle，localStorage 持久化）
    const presetSubBtns = doc.querySelectorAll('.np-img-sub-group[data-for="presetcat"] .np-img-sub-btn');
    const syncPresetToggle = () => {
        presetSubBtns.forEach(b => b.classList.toggle('active', presetGroupDims.has(b.getAttribute('data-group'))));
    };
    presetSubBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const dim = btn.getAttribute('data-group');
            if (presetGroupDims.has(dim)) presetGroupDims.delete(dim);
            else presetGroupDims.add(dim);
            persistPresetGroupDims();
            syncPresetToggle();
            renderKeepPage(); // 叠加 toggle 保持当前页（不跳回第一页）
            // 开启维度时重置全量扫描标记，确保 chatMetaByHash 补齐（旧的 meta 可能缺失）
            if (presetGroupDims.size > 0) _fullScanned = false;
        });
    });
    // 初始同步一次
    syncSubVisibility();
    syncPresetToggle();
    // chat 的 +按角色 toggle 初始状态
    chatSubBtns.forEach(b => {
        const d = b.getAttribute('data-group');
        if (d === 'character') b.classList.toggle('active', chatGroupDims.has(d));
    });

    // 搜索
    const search = doc.getElementById('np-img-search');
    if (search) {
        search.addEventListener('input', () => {
            searchTerm = search.value.trim().toLowerCase();
            reloadFirstPage();
        });
    }

    // 排序方式（与预设管理页同款图标按钮 + 下拉菜单交互）
    const IMG_SORT_OPTIONS = [
        { mode: 'dateDesc', label: '日期（新→旧）' },
        { mode: 'dateAsc', label: '日期（旧→新）' },
        { mode: 'nameAsc', label: '名称' },
    ];
    try {
        initSortControl(doc, {
            getCurrentMode: () => sortMode,
            onModeChange: (m) => {
                sortMode = m;
                try { localStorage.setItem(SORT_KEY, sortMode); } catch (e) { /* ignore */ }
                reloadFirstPage();
            },
        }, IMG_SORT_OPTIONS, 'np-img-sort');
    } catch (e) { /* 降级：排序控件不可用不影响其他 */ }

    // 全局「全部折叠 / 全部展开」（单层分组时顶层即叶子，同样生效）
    const allCollapseBtn = doc.getElementById('np-img-all-collapse');
    if (allCollapseBtn) allCollapseBtn.addEventListener('click', () => toggleAllCollapse(true));
    const allExpandBtn = doc.getElementById('np-img-all-expand');
    if (allExpandBtn) allExpandBtn.addEventListener('click', () => toggleAllCollapse(false));

    // 页码容器宽度变化 → 仅重渲页码（不重渲列表），让页码数跟随撑满宽度
    const pagerBox = doc.getElementById('np-img-pager-top');
    if (pagerBox && typeof ResizeObserver !== 'undefined' && !pagerBox._npResizeObs) {
        const ro = new ResizeObserver(() => {
            if (_allGroups.length > 0 && _totalPages > 1) renderPager();
        });
        ro.observe(pagerBox);
        pagerBox._npResizeObs = ro;
    }

    // lightbox 关闭 / 切图 / 下载
    const closeBtn = doc.getElementById('np-lightbox-close');
    if (closeBtn) closeBtn.addEventListener('click', closeLightbox);
    const prevBtn = doc.getElementById('np-lightbox-prev');
    if (prevBtn) prevBtn.addEventListener('click', () => stepLightbox(-1));
    const nextBtn = doc.getElementById('np-lightbox-next');
    if (nextBtn) nextBtn.addEventListener('click', () => stepLightbox(1));
    const dlBtn = doc.getElementById('np-lightbox-download');
    if (dlBtn) dlBtn.addEventListener('click', downloadLightboxImage);
    const lbInpaintBtn = doc.getElementById('np-lightbox-inpaint');
    if (lbInpaintBtn) lbInpaintBtn.addEventListener('click', () => { openLightboxTransformDialog('inpaint'); });
    const lbDelBtn = doc.getElementById('np-lightbox-delete');
    if (lbDelBtn) lbDelBtn.addEventListener('click', deleteLightboxImage);
    const lbFavBtn = doc.getElementById('np-lightbox-fav');
    if (lbFavBtn) lbFavBtn.addEventListener('click', () => {
        const item = _lbList[_lbIndex];
        if (!item) return;
        toggleFavoriteImage(item);
        updateLightboxFav();
        // 通知收藏 tab 刷新（lightbox 里收藏/取消也要同步列表）
        if (window.__refreshImageFavTab) window.__refreshImageFavTab();
    });
    const lbSetCurBtn = doc.getElementById('np-lightbox-setcurrent');
    if (lbSetCurBtn) lbSetCurBtn.addEventListener('click', () => {
        const item = _lbList[_lbIndex];
        if (!item) return;
        if (item.ccoreItem?.cat === 'ccore_chat') {
            setCcoreCurrentImage(item);
            return;
        }
        const md5 = (item.chatMeta && item.chatMeta.md5) || '';
        if (!md5) { showToast(doc, '此图无法设为当前选中', 'info'); return; }
        setCurrentImage(md5, item);
    });
    const lbMoreBtn = doc.getElementById('np-lightbox-more');
    if (lbMoreBtn) lbMoreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setLightboxDetailsOpen(!_lbDetailsOpen);
    });
    const box = doc.getElementById('np-lightbox');
    if (box) {
        box.addEventListener('click', (e) => {
            if (e.target === box) closeLightbox();
        });
        const lbImg = doc.getElementById('np-lightbox-img');
        if (lbImg) {
            lbImg.addEventListener('click', (e) => {
                e.stopPropagation();
                if (supportsHoverFine()) return;
                box.classList.toggle('is-controls-open');
            });
        }
        // 键盘左右切图（lightbox 打开时）
        box.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowLeft') stepLightbox(-1);
            else if (e.key === 'ArrowRight') stepLightbox(1);
            else if (e.key === 'Escape') closeLightbox();
        });
        box.setAttribute('tabindex', '-1');
    }

    // 扫描当前聊天（建立提示词→楼层/角色映射，供文生图按角色分组）
    const scanBtn = doc.getElementById('np-chat-scan');
    if (scanBtn) {
        scanBtn.addEventListener('click', async () => {
            try {
                scanBtn.disabled = true;
                scanBtn.textContent = '扫描中…';
                if (getMediaSource() === 'ccore') {
                    const res = syncCurrentOpenChatToImageIndex();
                    if (!res) {
                        showToast(doc, '当前未打开聊天，无法扫描', 'warning');
                        return;
                    }
                    await saveImageIndexNow();
                    showToast(doc, `已同步当前聊天媒体索引（新增 ${res.added} / 更新 ${res.updated} / 移除 ${res.removed}）`, 'success');
                    _orphanScanCache = null;
                    render();
                    try { window.__refreshReadMode?.(); } catch { /* 忽略 */ }
                } else {
                    await scanCurrentChat();
                    // 扫描完成：render 内会 reloadChatScan 重新加载扫描结果并重渲分组
                    render();
                }
            } catch (e) {
                errorLog('[聊天扫描] 失败:', e);
                showToast(doc, '扫描失败：' + (e?.message || e), 'error');
            } finally {
                scanBtn.disabled = false;
                scanBtn.textContent = '扫描聊天';
            }
        });
    }

    // 管理模式开关
    const manageBtn = doc.getElementById('np-img-manage');
    if (manageBtn) manageBtn.addEventListener('click', () => setManageMode(!manageMode));

    // 批量操作：清空 / 删除已选（删除按钮只在批量操作栏，顶栏不重复放）
    const clearBtn = doc.getElementById('np-img-sel-clear');
    if (clearBtn) clearBtn.addEventListener('click', () => { selectedSet.clear(); updateBatchBar(); render(); });
    const selDeleteBtn = doc.getElementById('np-img-sel-delete');
    if (selDeleteBtn) selDeleteBtn.addEventListener('click', deleteSelected);
    const selFavBtn = doc.getElementById('np-img-sel-fav');
    if (selFavBtn) selFavBtn.addEventListener('click', favoriteSelectedImages);

    // 初始同步一次批量栏状态
    updateBatchBar();

    // 本插件左侧角色栏与聊天/视图切换控件
    doc.getElementById('np-img-aside-toggle')?.addEventListener('click', () => {
        imgAsideCollapsed = !imgAsideCollapsed;
        try { localStorage.setItem(IMG_ASIDE_COLLAPSED_KEY, imgAsideCollapsed ? '1' : '0'); } catch { /* 忽略 */ }
        syncImgAsideLayout();
    });
    doc.getElementById('np-img-mobile-back')?.addEventListener('click', () => {
        doc.getElementById('np-img-split')?.classList.add('mobile-show-list');
    });
    doc.getElementById('np-img-aside-search')?.addEventListener('input', (e) => {
        ccoreAsideSearch = String(e.target?.value || '');
        if (getMediaSource() !== 'ccore') return;
        if (currentCat === 'chat') renderCcoreChatAsideAndSelect(collectMergedCcoreChatImages());
        else if (currentCat === 'character') renderCcoreCharLibAside(collectCharacterAvatarAssets(getImageCharacterStore()));
    });
    doc.getElementById('np-img-chat-select')?.addEventListener('change', (e) => {
        ccoreSelectedChatName = String(e.target?.value || '');
        reloadFirstPage();
    });
    doc.querySelectorAll('#np-img-view-modes .np-read-mode').forEach((btn) => {
        btn.addEventListener('click', () => {
            const v = btn.getAttribute('data-view');
            ccoreChatViewMode = v === 'stream' ? 'stream' : 'floor';
            try { localStorage.setItem(IMG_VIEW_MODE_KEY, ccoreChatViewMode); } catch { /* 忽略 */ }
            reloadFirstPage();
        });
    });
    syncImgAsideLayout();
}

/* ============ 初始化 ============ */

// 轻量初始化：仅绑定事件，不主动渲染。
// 渲染推迟到用户实际切到「图片管理」tab 时（renderImageManagerOnDemand），
// 避免打开抽屉/渲染预设时与图片读取抢资源、影响其他功能。
/* ============ 本插件媒体源（文内插图 / 角色头像 / 画风预览） ============ */

let ccoreManagerEventsBound = false;

let _orphanScanCache = null;
let _orphanScanLoading = false;
let _ccoreRendering = false;

const IMG_ASIDE_COLLAPSED_KEY = 'ccore_img_mgr_aside_collapsed';
const IMG_VIEW_MODE_KEY = 'ccore_img_mgr_view_mode';

let imgAsideCollapsed = (() => {
    try { return localStorage.getItem(IMG_ASIDE_COLLAPSED_KEY) === '1'; } catch { return false; }
})();
let ccoreChatViewMode = (() => {
    try {
        const v = localStorage.getItem(IMG_VIEW_MODE_KEY);
        return v === 'stream' ? 'stream' : 'floor';
    } catch {
        return 'floor';
    }
})();
let ccoreSelectedCharName = '';   // '' = 全部角色（文内插图）
let ccoreSelectedChatName = '';   // '' = 全部聊天（文内插图）
let ccoreSelectedLibCharId = '';  // '' = 全部角色库角色（角色头像）
let ccoreSelectedOutfitId = '';   // '' = 全部服装（服装预览）
let ccoreSelectedTryOnCharId = ''; // '' = 全部角色（服装试穿）
let ccoreAsideSearch = '';

function getCcoreCatLabel(cat) {
    if (cat === 'character') return '角色头像';
    if (cat === 'outfit') return '服装预览';
    if (cat === 'outfit_tryon') return '服装试穿';
    if (cat === 'preset') return '画风预览';
    if (cat === 'archive') return '归档图片';
    if (cat === 'orphan') return '孤立图片';
    return '文内插图';
}

function shouldShowCcoreAside() {
    return getMediaSource() === 'ccore' && (currentCat === 'chat' || currentCat === 'character' || currentCat === 'outfit' || currentCat === 'outfit_tryon');
}

function syncImgAsideLayout() {
    if (!doc) return;
    const splitEl = doc.getElementById('np-img-split');
    const toggleBtn = doc.getElementById('np-img-aside-toggle');
    const hasAside = shouldShowCcoreAside();
    if (splitEl) {
        splitEl.classList.toggle('np-img-aside-disabled', !hasAside);
        splitEl.classList.toggle('aside-collapsed', hasAside && imgAsideCollapsed);
        if (!hasAside) splitEl.classList.remove('mobile-show-list');
    }
    if (toggleBtn) {
        toggleBtn.textContent = imgAsideCollapsed ? '❯' : '❮';
        toggleBtn.title = imgAsideCollapsed ? '展开角色栏' : '收起角色栏';
    }
}

function buildCcoreRefDisplayKey(rec) {
    return [
        rec.path,
        rec.charName || '',
        rec.chatName || '',
        rec.mesId ?? 0,
        rec.outerSwipeId ?? 0,
        rec.planSwipeId ?? 0,
        rec.extraGenName || '',
        rec.extraVersionId ?? '',
        rec.slotId || '',
        rec.imageId || '',
    ].join('\0');
}

function collectMergedCcoreChatImages() {
    const ctx = getStContextForManager();
    const curChar = String(ctx?.characters?.[ctx?.characterId]?.name || ctx?.name2 || '').trim();
    const curChat = String(ctx?.chatId || '').trim();
    const chatArr = Array.isArray(ctx?.chat) ? ctx.chat : [];
    if (curChar && curChat && chatArr.length > 0) {
        try { syncCurrentOpenChatToImageIndex({ silent: true }); } catch { /* 忽略 */ }
    }
    const idx = getImageIndex();
    const liveList = (curChar && curChat && chatArr.length > 0)
        ? collectChatCcoreImages(externalChatStore.getHydratedCurrentChatMessages(), { chatId: curChat, chatName: curChat, characterName: curChar })
        : [];
    const mergedMap = new Map();
    for (const a of liveList) {
        const cleanPath = normalizeMediaPath(a.path);
        const idxRec = idx?.items?.[cleanPath];
        const refs = getImageIndexRefs(idx, a.path);
        const distinctChats = new Set(refs.map(r => `${r.charName}\0${r.chatName}`)).size;
        const item = {
            ...a,
            presetId: String(a.presetId || idxRec?.presetId || '').trim(),
            charName: curChar,
            chatName: curChat,
            isLive: true,
            sharedRefCount: Math.max(1, refs.length),
            sharedChatCount: Math.max(1, distinctChats),
        };
        mergedMap.set(buildCcoreRefDisplayKey(item), item);
    }
    for (const rec of expandAllIndexedImageRefs(idx)) {
        if (!rec?.path) continue;
        if (curChar && curChat && rec.charName === curChar && rec.chatName === curChat) continue;
        const refKey = buildCcoreRefDisplayKey(rec);
        if (mergedMap.has(refKey)) continue;
        mergedMap.set(refKey, {
            ...rec,
            key: `ccore:${rec.path}@${rec.charName}/${rec.chatName}#${rec.mesId}:${rec.outerSwipeId}:${rec.planSwipeId}:${rec.extraGenName || ''}:${rec.slotId}:${rec.imageId || ''}`,
            cat: 'ccore_chat',
            isLive: false,
        });
    }
    return [...mergedMap.values()];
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
        dot.title = `有 ${count} 张图片`;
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

function renderCcoreChatAsideAndSelect(allChatImages) {
    const listEl = doc.getElementById('np-img-aside-list');
    const chatSel = doc.getElementById('np-img-chat-select');
    if (!listEl) return;

    const pathsAll = new Set();
    const pathsByChar = new Map();
    const chatPathsByChar = new Map();
    for (const im of allChatImages) {
        if (chatOnlyCurrent && !im.isActive) continue;
        const cName = String(im.charName || '').trim() || '未关联角色';
        const sName = String(im.chatName || '').trim() || '未关联聊天';
        const imgKey = normalizeMediaPath(im.path || '') || String(im.key || '');
        if (!imgKey) continue;
        pathsAll.add(imgKey);
        if (!pathsByChar.has(cName)) pathsByChar.set(cName, new Set());
        pathsByChar.get(cName).add(imgKey);
        if (!chatPathsByChar.has(cName)) chatPathsByChar.set(cName, new Map());
        const cm = chatPathsByChar.get(cName);
        if (!cm.has(sName)) cm.set(sName, new Set());
        cm.get(sName).add(imgKey);
    }

    const realChars = listRealCharacters();
    const mergedChars = new Map();
    for (const rc of realChars) {
        if (!rc?.name) continue;
        mergedChars.set(rc.name, {
            name: rc.name,
            avatarUrl: rc.avatar ? getAvatarThumbUrl(rc.avatar) : '',
            count: pathsByChar.get(rc.name)?.size || 0,
        });
    }
    for (const [cName, pathSet] of pathsByChar.entries()) {
        if (!mergedChars.has(cName)) {
            mergedChars.set(cName, { name: cName, avatarUrl: '', count: pathSet.size });
        }
    }

    // 选中角色已不存在时回退「全部角色」
    if (ccoreSelectedCharName && !mergedChars.has(ccoreSelectedCharName)) {
        ccoreSelectedCharName = '';
        ccoreSelectedChatName = '';
    }

    const totalCount = pathsAll.size;
    const kw = ccoreAsideSearch.trim().toLowerCase();

    listEl.innerHTML = '';
    const allItem = renderAsideItemRow({
        active: !ccoreSelectedCharName,
        isEmpty: false,
        hasMedia: totalCount > 0,
        avatarUrl: '',
        fallbackChar: '全',
        title: '全部角色',
        count: totalCount,
    });
    allItem.row.addEventListener('click', () => {
        ccoreSelectedCharName = '';
        ccoreSelectedChatName = '';
        doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
        reloadFirstPage();
    });
    listEl.appendChild(allItem.wrap);

    const sortedChars = [...mergedChars.values()]
        .filter(c => !kw || c.name.toLowerCase().includes(kw))
        .sort((a, b) => {
            if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
            if (b.count !== a.count) return b.count - a.count;
            return a.name.localeCompare(b.name, 'zh-CN');
        });

    for (const c of sortedChars) {
        const item = renderAsideItemRow({
            active: ccoreSelectedCharName === c.name,
            isEmpty: c.count === 0,
            hasMedia: c.count > 0,
            avatarUrl: c.avatarUrl,
            fallbackChar: c.name.slice(0, 1) || '?',
            title: c.name,
            count: c.count,
        });
        item.row.addEventListener('click', () => {
            ccoreSelectedCharName = c.name;
            ccoreSelectedChatName = '';
            doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
            reloadFirstPage();
        });
        listEl.appendChild(item.wrap);
    }

    // 同步顶栏聊天下拉（仅在选定单角色时显示）
    if (chatSel) {
        if (!ccoreSelectedCharName) {
            chatSel.style.display = 'none';
            chatSel.innerHTML = '<option value="">全部聊天</option>';
        } else {
            const cm = chatPathsByChar.get(ccoreSelectedCharName) || new Map();
            const entries = [...cm.entries()]
                .map(([chatName, pathSet]) => [chatName, pathSet.size])
                .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
            if (ccoreSelectedChatName && !cm.has(ccoreSelectedChatName)) {
                ccoreSelectedChatName = '';
            }
            const charTotal = pathsByChar.get(ccoreSelectedCharName)?.size || 0;
            chatSel.innerHTML = `<option value="">全部聊天 (${charTotal})</option>`
                + entries.map(([chatName, cnt]) => `<option value="${escapeHtmlAttr(chatName)}"${chatName === ccoreSelectedChatName ? ' selected' : ''}>${escapeHtmlAttr(chatName)} (${cnt})</option>`).join('');
            chatSel.style.display = entries.length > 0 ? '' : 'none';
        }
    }
}

function escapeHtmlAttr(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderCcoreCharLibAside(avatarAssets) {
    const listEl = doc.getElementById('np-img-aside-list');
    const chatSel = doc.getElementById('np-img-chat-select');
    if (chatSel) chatSel.style.display = 'none';
    if (!listEl) return;

    const store = getImageCharacterStore();
    const chars = Array.isArray(store?.characters) ? store.characters : [];
    const countsById = new Map();
    const thumbById = new Map();
    for (const a of avatarAssets) {
        const id = a.charId || a.charName;
        countsById.set(id, (countsById.get(id) || 0) + 1);
        if (!thumbById.has(id) || a.isCurrentAvatar) {
            thumbById.set(id, a.path ? toFetchUrl(a.path) : '');
        }
    }

    if (ccoreSelectedLibCharId && !chars.some(c => c.id === ccoreSelectedLibCharId)) {
        ccoreSelectedLibCharId = '';
    }

    const totalCount = avatarAssets.length;
    const kw = ccoreAsideSearch.trim().toLowerCase();

    listEl.innerHTML = '';
    const allItem = renderAsideItemRow({
        active: !ccoreSelectedLibCharId,
        isEmpty: false,
        hasMedia: totalCount > 0,
        avatarUrl: '',
        fallbackChar: '全',
        title: '全部角色',
        count: totalCount,
    });
    allItem.row.addEventListener('click', () => {
        ccoreSelectedLibCharId = '';
        doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
        reloadFirstPage();
    });
    listEl.appendChild(allItem.wrap);

    const sortedChars = chars
        .filter(c => !kw || String(c.name || '').toLowerCase().includes(kw) || String(c.group || '').toLowerCase().includes(kw))
        .map(c => ({ c, count: countsById.get(c.id) || 0, thumb: thumbById.get(c.id) || '' }))
        .sort((a, b) => {
            if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
            if (b.count !== a.count) return b.count - a.count;
            return String(a.c.name || '').localeCompare(String(b.c.name || ''), 'zh-CN');
        });

    for (const { c, count, thumb } of sortedChars) {
        const item = renderAsideItemRow({
            active: ccoreSelectedLibCharId === c.id,
            isEmpty: count === 0,
            hasMedia: count > 0,
            avatarUrl: thumb,
            fallbackChar: String(c.name || '?').slice(0, 1),
            title: c.name || c.id,
            subText: c.group || '',
            count,
        });
        item.row.addEventListener('click', () => {
            ccoreSelectedLibCharId = c.id;
            doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
            reloadFirstPage();
        });
        listEl.appendChild(item.wrap);
    }
}

function renderCcoreOutfitLibAside(outfitAssets) {
    const listEl = doc.getElementById('np-img-aside-list');
    const chatSel = doc.getElementById('np-img-chat-select');
    if (chatSel) chatSel.style.display = 'none';
    if (!listEl) return;

    const store = getImageOutfitStore();
    const outfits = Array.isArray(store?.outfits) ? store.outfits : [];
    const countsById = new Map();
    const thumbById = new Map();
    for (const a of outfitAssets) {
        const id = a.outfitId || a.outfitName;
        countsById.set(id, (countsById.get(id) || 0) + 1);
        if (!thumbById.has(id) || a.isCurrentPreview) {
            thumbById.set(id, a.path ? toFetchUrl(a.path) : '');
        }
    }

    if (ccoreSelectedOutfitId && !outfits.some(o => o.id === ccoreSelectedOutfitId)) {
        ccoreSelectedOutfitId = '';
    }

    const totalCount = outfitAssets.length;
    const kw = ccoreAsideSearch.trim().toLowerCase();

    listEl.innerHTML = '';
    const allItem = renderAsideItemRow({
        active: !ccoreSelectedOutfitId,
        isEmpty: false,
        hasMedia: totalCount > 0,
        avatarUrl: '',
        fallbackChar: '全',
        title: '全部服装',
        count: totalCount,
    });
    allItem.row.addEventListener('click', () => {
        ccoreSelectedOutfitId = '';
        doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
        reloadFirstPage();
    });
    listEl.appendChild(allItem.wrap);

    const sortedOutfits = outfits
        .filter(o => !kw || String(o.name || '').toLowerCase().includes(kw) || String(o.group || '').toLowerCase().includes(kw))
        .map(o => ({ o, count: countsById.get(o.id) || 0, thumb: thumbById.get(o.id) || '' }))
        .sort((a, b) => {
            if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
            if (b.count !== a.count) return b.count - a.count;
            return String(a.o.name || '').localeCompare(String(b.o.name || ''), 'zh-CN');
        });

    for (const { o, count, thumb } of sortedOutfits) {
        const item = renderAsideItemRow({
            active: ccoreSelectedOutfitId === o.id,
            isEmpty: count === 0,
            hasMedia: count > 0,
            avatarUrl: thumb,
            fallbackChar: '服',
            title: o.name || o.id,
            subText: o.group || '',
            count,
        });
        item.row.addEventListener('click', () => {
            ccoreSelectedOutfitId = o.id;
            doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
            reloadFirstPage();
        });
        listEl.appendChild(item.wrap);
    }
}

function renderCcoreOutfitTryOnAside(tryOnAssets) {
    const listEl = doc.getElementById('np-img-aside-list');
    if (!listEl) return;
    const charStore = getImageCharacterStore();
    const chars = Array.isArray(charStore.characters) ? charStore.characters : [];
    const countsByChar = new Map();
    const charInfoById = new Map();
    for (const c of chars) {
        if (c?.id) charInfoById.set(c.id, c);
    }
    for (const a of tryOnAssets) {
        const cid = a.charId || '';
        if (!cid) continue;
        countsByChar.set(cid, (countsByChar.get(cid) || 0) + 1);
    }

    const validIds = new Set([...chars.map(c => c.id), ...countsByChar.keys()]);
    if (ccoreSelectedTryOnCharId && !validIds.has(ccoreSelectedTryOnCharId)) {
        ccoreSelectedTryOnCharId = '';
    }

    const kw = ccoreAsideSearch.trim().toLowerCase();
    listEl.innerHTML = '';
    const allItem = renderAsideItemRow({
        active: !ccoreSelectedTryOnCharId,
        isEmpty: false,
        hasMedia: tryOnAssets.length > 0,
        avatarUrl: '',
        fallbackChar: '全',
        title: '全部角色',
        count: tryOnAssets.length,
    });
    allItem.row.addEventListener('click', () => {
        ccoreSelectedTryOnCharId = '';
        doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
        reloadFirstPage();
    });
    listEl.appendChild(allItem.wrap);

    const entries = [...validIds].map((id) => {
        const ch = charInfoById.get(id);
        return {
            id,
            name: ch?.name || id,
            group: ch?.group || '',
            avatarUrl: ch?.avatarPath ? toFetchUrl(ch.avatarPath) : '',
            count: countsByChar.get(id) || 0,
        };
    }).filter(e => !kw || e.name.toLowerCase().includes(kw) || e.group.toLowerCase().includes(kw))
        .sort((a, b) => {
            if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
            if (b.count !== a.count) return b.count - a.count;
            return a.name.localeCompare(b.name, 'zh-CN');
        });

    for (const e of entries) {
        const item = renderAsideItemRow({
            active: ccoreSelectedTryOnCharId === e.id,
            isEmpty: e.count === 0,
            hasMedia: e.count > 0,
            avatarUrl: e.avatarUrl,
            fallbackChar: e.name.slice(0, 1) || '?',
            title: e.name,
            subText: e.group,
            count: e.count,
        });
        item.row.addEventListener('click', () => {
            ccoreSelectedTryOnCharId = e.id;
            doc.getElementById('np-img-split')?.classList.remove('mobile-show-list');
            reloadFirstPage();
        });
        listEl.appendChild(item.wrap);
    }
}

function ensureOrphanScanLoaded() {
    if (_orphanScanCache !== null || _orphanScanLoading) return;
    _orphanScanLoading = true;
    Promise.all([imageIndexReady().catch(() => {}), charStoreReady().catch(() => {}), outfitStoreReady().catch(() => {}), promptLibReady().catch(() => {}), listImages({ folder: IMAGE_FOLDERS.images })])
        .then(([, , , , diskItems]) => {
            const diskPaths = (Array.isArray(diskItems) ? diskItems : []).map(it => typeof it === 'string' ? it : (it?.path || '')).filter(Boolean);
            _orphanScanCache = computeOrphanDiskImages(diskPaths, {
                index: getImageIndex(),
                characterStore: getImageCharacterStore(),
                outfitStore: getImageOutfitStore(),
                promptLibrary: getPromptLibrary(),
            });
        })
        .catch((err) => {
            errorLog('[ImageManager] 扫描孤立图片失败:', err);
            _orphanScanCache = [];
        })
        .finally(() => {
            _orphanScanLoading = false;
            if (doc && getMediaSource() === 'ccore' && currentCat === 'orphan') {
                const active = doc.querySelector('.content-area .view-section.active');
                if (active?.id === 'view-vibe') render();
            }
        });
}

function getStContextForManager() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function syncCcoreManagerToolbarUi() {
    if (!doc) return;
    const isCcore = getMediaSource() === 'ccore';
    const catLabel = doc.getElementById('np-img-cat-label');
    if (catLabel) {
        if (isCcore) {
            catLabel.textContent = getCcoreCatLabel(currentCat);
        } else {
            const labels = { chat: '文生图', character: '角色图', outfit: '服装图' };
            catLabel.textContent = labels[currentCat] || '文生图';
        }
    }

    syncImgAsideLayout();

    const ccoreControls = doc.getElementById('np-img-ccore-chat-controls');
    if (ccoreControls) {
        ccoreControls.style.display = (isCcore && currentCat === 'chat') ? 'inline-flex' : 'none';
    }
    const modeBtns = doc.querySelectorAll('#np-img-view-modes .np-read-mode');
    modeBtns.forEach(b => b.classList.toggle('active', b.getAttribute('data-view') === ccoreChatViewMode));

    const collapseBtn = doc.getElementById('np-img-all-collapse');
    const expandBtn = doc.getElementById('np-img-all-expand');
    const hideCollapse = isCcore && currentCat === 'chat' && ccoreChatViewMode === 'stream';
    if (collapseBtn) collapseBtn.style.display = hideCollapse ? 'none' : '';
    if (expandBtn) expandBtn.style.display = hideCollapse ? 'none' : '';

    const sub = doc.getElementById('np-img-sub');
    if (sub) {
        const chatGroup = sub.querySelector('.np-img-sub-group[data-for="chat"]');
        const presetGroup = sub.querySelector('.np-img-sub-group[data-for="presetcat"]');
        if (isCcore) {
            if (chatGroup) {
                chatGroup.style.display = currentCat === 'chat' ? 'inline-flex' : 'none';
                chatGroup.querySelectorAll('.np-img-sub-btn[data-group]').forEach(btn => {
                    btn.style.display = 'none';
                });
            }
            if (presetGroup) presetGroup.style.display = 'none';
        } else {
            if (chatGroup) {
                chatGroup.style.display = currentCat === 'chat' ? 'inline-flex' : 'none';
                chatGroup.querySelectorAll('.np-img-sub-btn[data-group]').forEach(btn => {
                    btn.style.display = '';
                });
            }
            if (presetGroup) {
                presetGroup.style.display = (currentCat === 'character' || currentCat === 'outfit') ? 'inline-flex' : 'none';
            }
        }
    }

    const onlyCur = doc.getElementById('np-img-only-current');
    if (onlyCur) {
        if (isCcore) {
            const vis = currentCat === 'chat';
            onlyCur.style.display = vis ? '' : 'none';
            onlyCur.disabled = !vis;
            onlyCur.classList.toggle('active', vis && chatOnlyCurrent);
        } else if (typeof onlyCur._npSync === 'function') {
            onlyCur._npSync();
        }
    }
}

function buildCcoreGroups() {
    if (currentCat === 'character') {
        const charStore = getImageCharacterStore();
        const assets = collectCharacterAvatarAssets(charStore);
        renderCcoreCharLibAside(assets);
        const filteredAssets = ccoreSelectedLibCharId
            ? assets.filter(a => a.charId === ccoreSelectedLibCharId)
            : assets;
        const byChar = new Map();
        for (const a of filteredAssets) {
            const gKey = a.charId || a.charName;
            if (!byChar.has(gKey)) {
                byChar.set(gKey, {
                    key: gKey,
                    label: a.group && a.group !== '未分组' ? `[${a.group}] ${a.charName}` : a.charName,
                    date: a.createdAt || 0,
                    images: [],
                });
            }
            const grp = byChar.get(gKey);
            grp.date = Math.max(grp.date, a.createdAt || 0);
            grp.images.push({
                source: 'ccore',
                ccoreCat: 'ccore_char',
                ccoreItem: a,
                key: a.key,
                title: `${a.charName} 头像`,
                path: a.path,
                date: a.createdAt || 0,
                isCurrent: a.isCurrentAvatar,
                meta: null,
            });
        }
        return [...byChar.values()];
    }

    if (currentCat === 'outfit') {
        const outfitStore = getImageOutfitStore();
        const assets = collectOutfitPreviewAssets(outfitStore);
        renderCcoreOutfitLibAside(assets);
        const filteredAssets = ccoreSelectedOutfitId
            ? assets.filter(a => a.outfitId === ccoreSelectedOutfitId)
            : assets;
        const byOutfit = new Map();
        for (const a of filteredAssets) {
            const gKey = a.outfitId || a.outfitName;
            if (!byOutfit.has(gKey)) {
                byOutfit.set(gKey, {
                    key: gKey,
                    label: a.group && a.group !== '未分组' ? `[${a.group}] ${a.outfitName}` : a.outfitName,
                    date: a.createdAt || 0,
                    images: [],
                });
            }
            const grp = byOutfit.get(gKey);
            grp.date = Math.max(grp.date, a.createdAt || 0);
            grp.images.push({
                source: 'ccore',
                ccoreCat: 'ccore_outfit',
                ccoreItem: a,
                key: a.key,
                title: `${a.outfitName} 预览`,
                path: a.path,
                date: a.createdAt || 0,
                isCurrent: a.isCurrentPreview,
                meta: null,
            });
        }
        return [...byOutfit.values()];
    }

    if (currentCat === 'outfit_tryon') {
        const outfitStore = getImageOutfitStore();
        const charStore = getImageCharacterStore();
        const assets = collectOutfitTryOnAssets(outfitStore, charStore);
        renderCcoreOutfitTryOnAside(assets);
        const filteredAssets = ccoreSelectedTryOnCharId
            ? assets.filter(a => a.charId === ccoreSelectedTryOnCharId)
            : assets;
        const byChar = new Map();
        for (const a of filteredAssets) {
            const gKey = a.charId || a.charName;
            if (!byChar.has(gKey)) {
                byChar.set(gKey, {
                    key: gKey,
                    label: a.charGroup && a.charGroup !== '未分组' ? `[${a.charGroup}] ${a.charName}` : a.charName,
                    date: a.createdAt || 0,
                    images: [],
                });
            }
            const grp = byChar.get(gKey);
            grp.date = Math.max(grp.date, a.createdAt || 0);
            grp.images.push({
                source: 'ccore',
                ccoreCat: 'ccore_outfit_tryon',
                ccoreItem: a,
                key: a.key,
                title: `${a.charName} · ${a.outfitName}`,
                path: a.path,
                date: a.createdAt || 0,
                isCurrent: a.isCurrentPreview,
                meta: null,
            });
        }
        return [...byChar.values()];
    }

    if (currentCat === 'preset') {
        const lib = getPromptLibrary();
        const assets = collectPresetPreviewAssets(lib);
        const byGroup = new Map();
        for (const a of assets) {
            const gKey = a.groupId || a.groupName || '画风预设';
            if (!byGroup.has(gKey)) {
                byGroup.set(gKey, {
                    key: gKey,
                    label: a.groupName || '画风预设',
                    date: a.createdAt || 0,
                    images: [],
                });
            }
            const grp = byGroup.get(gKey);
            grp.date = Math.max(grp.date, a.createdAt || 0);
            grp.images.push({
                source: 'ccore',
                ccoreCat: 'ccore_preset',
                ccoreItem: a,
                key: a.key,
                title: a.label,
                path: a.path,
                date: a.createdAt || 0,
                isCurrent: false,
                meta: { yushe: a.label },
            });
        }
        return [...byGroup.values()];
    }

    if (currentCat === 'archive') {
        const archived = getArchivedImages();
        if (!Array.isArray(archived) || archived.length === 0) return [];
        return [{
            key: 'archive_all',
            label: `归档图片 (${archived.length}张)`,
            date: archived[0]?.createdAt || Date.now(),
            images: archived.map((rec) => ({
                source: 'ccore',
                ccoreCat: 'ccore_archive',
                ccoreItem: { ...rec, cat: 'ccore_archive', key: `ccore:${rec.path}` },
                key: `ccore:${rec.path}`,
                title: rec.label || rec.prompt || (rec.path.split('/').pop() || rec.path),
                path: rec.path,
                date: rec.createdAt || 0,
                isCurrent: false,
                meta: {
                    change: rec.prompt || '',
                    yushe: rec.yushe || '',
                },
            })),
        }];
    }

    if (currentCat === 'orphan') {
        ensureOrphanScanLoaded();
        if (!Array.isArray(_orphanScanCache) || _orphanScanCache.length === 0) return [];
        return [{
            key: 'orphan_disk',
            label: `未归属 / 孤立图片 (${_orphanScanCache.length}张)`,
            date: Date.now(),
            images: _orphanScanCache.map((p) => ({
                source: 'ccore',
                ccoreCat: 'ccore_orphan',
                ccoreItem: { cat: 'ccore_orphan', path: p, key: `ccore:${p}` },
                key: `ccore:${p}`,
                title: p.split('/').pop() || p,
                path: p,
                date: 0,
                isCurrent: false,
                meta: null,
            })),
        }];
    }

    // chat -> 合并当前打开聊天实时数据 + 持久化索引，并渲染左侧角色栏与聊天下拉
    const allChatImages = collectMergedCcoreChatImages();
    renderCcoreChatAsideAndSelect(allChatImages);

    const filtered = allChatImages.filter((a) => {
        if (chatOnlyCurrent && !a.isActive) return false;
        const cName = String(a.charName || '').trim() || '未关联角色';
        const sName = String(a.chatName || '').trim() || '未关联聊天';
        if (ccoreSelectedCharName && cName !== ccoreSelectedCharName) return false;
        if (ccoreSelectedChatName && sName !== ccoreSelectedChatName) return false;
        return true;
    });

    const swipesByFloor = new Map();
    for (const a of filtered) {
        const fKey = `${a.charName}::${a.chatName}::${a.mesId}`;
        if (!swipesByFloor.has(fKey)) swipesByFloor.set(fKey, new Set());
        swipesByFloor.get(fKey).add(Number(a.outerSwipeId) || 0);
    }

    const toDisplayImg = (a) => {
        const fKey = `${a.charName}::${a.chatName}::${a.mesId}`;
        const outerSwipeNum = Number(a.outerSwipeId) || 0;
        const showSwipeTag = outerSwipeNum > 0 || (swipesByFloor.get(fKey)?.size || 0) > 1;
        const swipePrefix = showSwipeTag ? `Swipe ${outerSwipeNum + 1} · ` : '';
        return {
            source: 'ccore',
            ccoreCat: 'ccore_chat',
            ccoreItem: a,
            key: a.key,
            title: `${swipePrefix}${a.extraGenName ? `番外:${a.extraGenName} · ` : ''}${a.slotId} · ${a.promptSummary}`,
            path: a.path,
            date: a.createdAt || 0,
            isCurrent: a.isActive,
            meta: {
                resolvedPrompt: a.promptSummary,
                yushe: a.presetId,
                seed: a.seed ?? '',
            },
        };
    };

    if (ccoreChatViewMode === 'stream') {
        if (filtered.length === 0) return [];
        const sortedRaw = [...filtered].sort((a, b) => (
            (Number(a.mesId) - Number(b.mesId))
            || (Number(a.slotIndex || 0) - Number(b.slotIndex || 0))
            || (Number(a.createdAt || 0) - Number(b.createdAt || 0))
        ));
        let sorted = sortedRaw;
        if (!ccoreSelectedChatName) {
            const seenPaths = new Set();
            sorted = sortedRaw.filter((item) => {
                const normPath = normalizeMediaPath(item?.path || '');
                if (!normPath || seenPaths.has(normPath)) return false;
                seenPaths.add(normPath);
                return true;
            });
        }
        const streamLabel = ccoreSelectedCharName
            ? (ccoreSelectedChatName ? `${ccoreSelectedChatName}（连续流 · ${sorted.length}张）` : `${ccoreSelectedCharName}（连续流 · ${sorted.length}张）`)
            : `全部文内插图（连续流 · ${sorted.length}张）`;
        return [{
            key: `stream::${ccoreSelectedCharName}::${ccoreSelectedChatName}`,
            label: streamLabel,
            date: Math.max(...sorted.map(x => Number(x.createdAt) || 0), 0),
            images: sorted.map(toDisplayImg),
        }];
    }

    const byGroup = new Map();
    for (const a of filtered) {
        const gKey = `${a.charName}::${a.chatName}::${a.mesId}`;
        if (!byGroup.has(gKey)) {
            let label;
            if (ccoreSelectedCharName && ccoreSelectedChatName) {
                label = `楼层 ${a.mesId}${a.speaker ? ` · ${a.speaker}` : ''}`;
            } else if (ccoreSelectedCharName) {
                label = `${a.chatName || '聊天'} · 楼层 ${a.mesId}`;
            } else {
                const srcPrefix = [a.charName, a.chatName].filter(Boolean).join(' / ');
                label = srcPrefix ? `${srcPrefix} · 楼层 ${a.mesId}` : `楼层 ${a.mesId} · ${a.speaker || ''}`;
            }
            byGroup.set(gKey, {
                key: gKey,
                label,
                date: a.createdAt || 0,
                images: [],
            });
        }
        const grp = byGroup.get(gKey);
        grp.date = Math.max(grp.date, a.createdAt || 0);
        grp.images.push(toDisplayImg(a));
    }
    return [...byGroup.values()];
}

function renderCcoreManager() {
    if (!doc || _ccoreRendering) return;
    const list = doc.getElementById('np-img-list');
    const empty = doc.getElementById('np-img-empty');
    if (!list) return;

    _ccoreRendering = true;
    try {
        list.innerHTML = '';
        removePager();

        _allGroups = buildCcoreGroups();
        if (searchTerm) {
            _allGroups = _allGroups.filter(g => (
                g.label.toLowerCase().includes(searchTerm)
                || g.images.some(im => (im.title || '').toLowerCase().includes(searchTerm))
            ));
        }
        sortGroupNodes(_allGroups);

        let totalLeaf = 0;
        _allGroups.forEach(g => { totalLeaf += countLeafGroups(g); });
        _defaultCollapseLeaf = totalLeaf >= LEAF_COLLAPSE_THRESHOLD;

        if (_allGroups.length === 0) {
            if (empty) {
                empty.textContent = currentCat === 'chat'
                    ? '当前聊天暂无本插件生成的正文插图'
                    : currentCat === 'character'
                        ? '角色库暂无头像图片'
                        : currentCat === 'outfit'
                            ? '服装库暂无预览图片'
                            : currentCat === 'outfit_tryon'
                                ? '暂无已关联角色的服装试穿图（可在服装库用角色试穿生图，或在工具箱手动映射）'
                                : currentCat === 'archive'
                                ? '暂无归档图片（可在工具箱将智绘姬剩余图片转移至归档）'
                                : currentCat === 'orphan'
                                    ? (_orphanScanLoading ? '正在扫描磁盘孤立图片…' : '未发现孤立图片（磁盘图片均已关联）')
                                    : '提示词库画风预设暂无预览图';
                empty.style.display = 'block';
            }
            updateCcoreBatchBar();
            return;
        }
        if (empty) empty.style.display = 'none';

        _pages = computePages();
        _totalPages = Math.max(1, _pages.length);
        if (_currentPage > _totalPages) _currentPage = _totalPages;
        if (_currentPage < 1) _currentPage = 1;

        const page = _pages[_currentPage - 1] || { start: 0, end: _allGroups.length };
        list.innerHTML = '';
        appendGroups(page.start, page.end);
        renderPager();
        updateCcoreBatchBar();
    } finally {
        _ccoreRendering = false;
    }
}

function toggleCcoreFavoriteForManager(img) {
    if (!img?.path) return false;
    const next = toggleCcoreImageFavorite({
        path: img.path,
        cat: img.ccoreCat || img.ccoreItem?.cat || 'ccore_chat',
        label: img.title || '',
    });
    showToast(doc, next ? '已收藏 ♥' : '已取消收藏', next ? 'success' : 'info');
    render();
    return next;
}

function favoriteCcoreSelectedImages() {
    let added = 0;
    for (const img of collectLeafImages(_allGroups)) {
        if (selectedSet.has(imgKey(img)) && !isCcoreImageFavorited(img.path)) {
            toggleCcoreImageFavorite({
                path: img.path,
                cat: img.ccoreCat || img.ccoreItem?.cat || 'ccore_chat',
                label: img.title || '',
                forceState: true,
            });
            added += 1;
        }
    }
    showToast(doc, added ? `已收藏 ${added} 张` : '所选图片已全部收藏', added ? 'success' : 'info');
    render();
}

function updateCcoreBatchBar() {
    if (!doc) return;
    const bar = doc.getElementById('np-img-batchbar');
    const count = doc.getElementById('np-img-sel-count');
    const del = doc.getElementById('np-img-sel-delete');
    const fav = doc.getElementById('np-img-sel-fav');
    if (bar) bar.style.display = manageMode ? 'flex' : 'none';
    if (count) count.textContent = `已选 ${selectedSet.size} 张`;
    const canBatchDel = currentCat === 'chat' || currentCat === 'archive' || currentCat === 'orphan';
    if (del) {
        del.disabled = !canBatchDel || selectedSet.size === 0;
        del.title = currentCat === 'archive'
            ? '删除已选归档图片'
            : (currentCat === 'orphan'
                ? '删除已选孤立图片'
                : (canBatchDel ? '删除已选正文插图' : '角色头像 / 服装图 / 画风预览请到对应管理页删除'));
    }
    if (fav) fav.disabled = selectedSet.size === 0;
    doc.querySelectorAll('.np-img-fav').forEach(f => { f.style.display = manageMode ? 'none' : 'block'; });
    doc.querySelectorAll('.np-img-check').forEach(cb => {
        cb.style.display = manageMode ? 'block' : 'none';
    });
}

function setCcoreCurrentImage(img) {
    const it = img?.ccoreItem;
    if (!it || it.cat !== 'ccore_chat') return;
    const res = it.extraGenName
        ? switchExtraSlotActiveImage(it.mesId, it.extraGenName, it.outerSwipeId, it.extraVersionId, it.planSwipeId, it.slotId, it.imageId)
        : switchSlotActiveImage(it.mesId, it.outerSwipeId, it.planSwipeId, it.slotId, it.imageId);
    if (!res) {
        showToast(doc, '切换当前版本失败', 'error');
        return;
    }
    try { saveChatConditional?.(); } catch { /* 忽略 */ }
    if (!it.extraGenName) {
        try { renderInlineImagesForMessage(it.mesId); } catch { /* 忽略 */ }
    }
    showToast(doc, '已设为当前选中版本', 'success');
    render();
    if (_lbList && _lbList.length > 0) {
        _lbList.forEach(lb => {
            if (
                lb.ccoreItem
                && lb.ccoreItem.mesId === it.mesId
                && lb.ccoreItem.slotId === it.slotId
                && (lb.ccoreItem.extraGenName || '') === (it.extraGenName || '')
                && (lb.ccoreItem.extraVersionId ?? null) === (it.extraVersionId ?? null)
            ) {
                lb.isCurrent = lb.ccoreItem.imageId === it.imageId;
                lb.ccoreItem.isActive = lb.isCurrent;
            }
        });
        updateLightboxSetCurBtn();
    }
    try { window.__refreshReadMode?.(); } catch { /* 忽略 */ }
}

async function deleteCcoreImagesList(items) {
    const orphanItems = items.filter(im => im?.ccoreItem?.cat === 'ccore_orphan');
    if (orphanItems.length > 0 && orphanItems.length === items.length) {
        const okOrph = await confirmWithDialog(doc, {
            title: '清理孤立图片',
            message: orphanItems.length === 1
                ? '确定永久删除这张未归属的磁盘图片？'
                : `确定批量永久删除选中的 ${orphanItems.length} 张孤立图片？`,
            confirmText: '确认删除',
        });
        if (!okOrph) return false;
        let delN = 0;
        for (const im of orphanItems) {
            try {
                await deleteImage(im.path);
                delN += 1;
                if (_orphanScanCache) _orphanScanCache = _orphanScanCache.filter(p => p !== im.path);
            } catch (err) { errorLog('[ImageManager] 删除孤立图片失败:', err); }
        }
        if (delN > 0) showToast(doc, `已删除 ${delN} 张孤立图片`, 'success');
        return delN > 0;
    }
    const archiveItems = items.filter(im => im?.ccoreItem?.cat === 'ccore_archive');
    if (archiveItems.length > 0 && archiveItems.length === items.length) {
        const okArch = await confirmWithDialog(doc, {
            title: '删除归档图片',
            message: archiveItems.length === 1
                ? '确定永久删除这张归档图片？（若仍被聊天槽位引用，仅移除归档记录并保留磁盘文件）'
                : `确定批量永久删除选中的 ${archiveItems.length} 张归档图片？（若仍被聊天槽位引用，仅移除归档记录并保留磁盘文件）`,
            confirmText: '确认删除',
        });
        if (!okArch) return false;
        const deletedPaths = [];
        for (const im of archiveItems) {
            try {
                const hasChatRef = countOtherIndexedRefs(im.path, {}) > 0;
                if (!hasChatRef) {
                    await deleteImage(im.path);
                }
                deletedPaths.push(im.path);
            } catch (err) {
                errorLog('[ImageManager] 删除归档图片失败:', err);
            }
        }
        if (deletedPaths.length > 0) {
            removeArchivedImages(deletedPaths);
            try { await saveImageIndexNow(); } catch { /* 忽略 */ }
            showToast(doc, `已删除 ${deletedPaths.length} 张归档图片`, 'success');
        }
        return deletedPaths.length > 0;
    }
    const chatItems = items.filter(im => im?.ccoreItem?.cat === 'ccore_chat');
    if (chatItems.length === 0) {
        showToast(doc, '仅支持在此删除正文插图、归档图片或孤立图片，头像/服装/画风图请至对应管理页移除', 'warning');
        return false;
    }
    const livePreviewItems = chatItems.filter(im => im.ccoreItem?.isLive !== false);
    const sharedCount = livePreviewItems.filter((im) => {
        const c = im.ccoreItem;
        if (!c?.path) return false;
        const scope = {
            charName: c.charName || '',
            chatName: c.chatName || '',
            mesId: c.mesId,
            outerSwipeId: c.outerSwipeId,
            planSwipeId: c.planSwipeId,
            slotId: c.slotId,
            imageId: c.imageId,
            ...(c.extraGenName ? { extraGenName: c.extraGenName, extraVersionId: c.extraVersionId } : {}),
        };
        return countOtherIndexedRefs(c.path, scope) > 0;
    }).length;
    const sharedHint = sharedCount > 0
        ? `其中 ${sharedCount} 张图同时被其他聊天/槽位引用，将仅解除当前聊天引用并保留磁盘文件。`
        : '';
    const ok = await confirmWithDialog(doc, {
        title: '删除图片',
        message: chatItems.length === 1
            ? (sharedCount > 0 ? '确定移除这张正文插图引用？' : '确定删除这张正文插图？（将同步删除磁盘文件）')
            : `确定批量处理选中的 ${chatItems.length} 张正文插图？`,
        hint: sharedHint,
        confirmText: '确认删除',
    });
    if (!ok) return false;

    const affectedMes = new Set();
    let deleted = 0;
    const liveChatItems = chatItems.filter(im => im.ccoreItem?.isLive !== false);
    if (liveChatItems.length === 0) {
        showToast(doc, '非当前打开聊天的图片请切换到对应聊天后删除（避免写错聊天）', 'warning');
        return false;
    }
    for (const im of liveChatItems) {
        const c = im.ccoreItem;
        const done = c.extraGenName
            ? await deleteExtraSlotSingleImage(c.mesId, c.extraGenName, c.outerSwipeId, c.extraVersionId, c.planSwipeId, c.slotId, c.imageId)
            : await deleteSlotSingleImage(c.mesId, c.outerSwipeId, c.planSwipeId, c.slotId, c.imageId);
        if (done) {
            deleted += 1;
            if (!c.extraGenName) affectedMes.add(c.mesId);
            if (isCcoreImageFavorited(c.path)) {
                toggleCcoreImageFavorite({ path: c.path, forceState: false });
            }
        }
    }
    if (deleted > 0) {
        try { await saveChatConditional?.(); } catch { /* 忽略 */ }
        affectedMes.forEach(mid => {
            try { renderInlineImagesForMessage(mid); } catch { /* 忽略 */ }
        });
        showToast(doc, `已删除 ${deleted} 张正文插图`, 'success');
    }
    return deleted > 0;
}

async function deleteCcoreLightboxImage() {
    if (!_lbList.length || _lbIndex < 0) return;
    const ok = await deleteCcoreImagesList([_lbList[_lbIndex]]);
    if (!ok) return;
    closeLightbox();
    render();
}

async function deleteCcoreSelected() {
    if (selectedSet.size === 0) return;
    const picked = [];
    const seenKeys = new Set();
    for (const im of collectLeafImages(_allGroups)) {
        const k = imgKey(im);
        if (selectedSet.has(k) && !seenKeys.has(k)) {
            seenKeys.add(k);
            picked.push(im);
        }
    }
    if (picked.length === 0) return;
    const ok = await deleteCcoreImagesList(picked);
    if (!ok) return;
    selectedSet.clear();
    setManageMode(false);
    render();
}

function bindMediaSourceManagerEvents() {
    if (ccoreManagerEventsBound) return;
    ccoreManagerEventsBound = true;
    window.addEventListener(MEDIA_SOURCE_EVENT, () => {
        if (!doc) return;
        selectedSet.clear();
        setManageMode(false);
        _currentPage = 1;
        if (getMediaSource() !== 'ccore' && (currentCat === 'orphan' || currentCat === 'preset' || currentCat === 'archive' || currentCat === 'outfit_tryon')) currentCat = 'chat';
        syncCcoreManagerToolbarUi();
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-vibe') render();
    });
    window.addEventListener(IMAGE_INDEX_UPDATED_EVENT, () => {
        _orphanScanCache = null;
        if (_ccoreRendering || !doc || getMediaSource() !== 'ccore') return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-vibe' && (currentCat === 'chat' || currentCat === 'archive' || currentCat === 'orphan')) render();
    });
    window.addEventListener(IMAGE_FAVORITES_CHANGED_EVENT, () => {
        if (!doc || getMediaSource() !== 'ccore') return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-vibe') render();
    });
    Promise.all([charStoreReady().catch(() => {}), outfitStoreReady().catch(() => {}), promptLibReady().catch(() => {})]).then(() => {
        if (!doc || getMediaSource() !== 'ccore') return;
        const active = doc.querySelector('.content-area .view-section.active');
        if (active?.id === 'view-vibe' && (currentCat === 'character' || currentCat === 'outfit' || currentCat === 'outfit_tryon' || currentCat === 'preset')) {
            render();
        }
    });
}

export function initImageManager(iframeDocument) {
    bindMediaSourceManagerEvents();
    doc = iframeDocument;
    if (!doc.getElementById('np-img-list')) return;
    ensureUnifiedLightboxCss(doc);
    setDeleteDoc(doc);
    setChatScanDoc(doc);
    try {
        bindControls();
        syncDupContext();
    } catch (e) {
        errorLog('[图片管理] 初始化失败（不影响预设管理）:', e);
    }
}

// 按需渲染：由 nav 切换到图片管理 tab 时调用。
// keepAlive 模式下打开抽屉若默认停在图片 tab，本函数也会在切换/显示时被触发。
export function renderImageManagerOnDemand(iframeDocument) {
    if (!iframeDocument) return;
    doc = iframeDocument;
    if (!doc.getElementById('np-img-list')) return;
    try {
        reloadFavs(); // 每次渲染前同步最新收藏状态（收藏 tab 可能已变更）
        render();
    } catch (e) {
        errorLog('[图片管理] 渲染失败（不影响预设管理）:', e);
    }
}

// 保留旧导出名作为别名，避免调用方遗漏（实际不再主动调用）
export function syncImageManager(iframeDocument) {
    renderImageManagerOnDemand(iframeDocument);
}

// 共享 lightbox：供收藏 tab 等外部模块打开图片预览。
// list 项需含 title/path（可选 entry/imageId/meta/dup/key）。
// opts.noDelete=true 时隐藏删除按钮（收藏 tab 删除语义=取消收藏，不物理删图）；下载/红心保留。
export function openSharedLightbox(list, index, opts = {}) {
    openLightbox(list, index);
    const delBtn = doc && doc.getElementById('np-lightbox-delete');
    if (delBtn) delBtn.style.display = opts.noDelete ? 'none' : '';
}
