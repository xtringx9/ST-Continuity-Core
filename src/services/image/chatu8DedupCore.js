// src/services/image/chatu8DedupCore.js
// 智绘姬（st-chatu8）已迁移重复图查重与安全清理纯核心逻辑（零 ST 依赖）。
// 所有函数均严格保护 ccore_images/ 目录，绝不将其纳入待删候选或 pathsToDelete。

import { normalizeMediaPath } from './ccoreMediaCore.js';

/**
 * 判断路径是否位于本插件受保护的 ccore_images/ 目录下（大小写不敏感、兼容反斜杠与前导斜杠）
 * @param {string} rawPath
 * @returns {boolean}
 */
export function isInsideCcoreImages(rawPath) {
    const clean = normalizeMediaPath(rawPath).toLowerCase();
    if (!clean) return false;
    return clean.startsWith('user/images/ccore_images/') || clean.startsWith('ccore_images/');
}

/**
 * 格式化字节大小为可读字符串
 * @param {number} bytes
 * @returns {string}
 */
export function formatByteSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * 返回当前运行环境使用的字节指纹算法模式（HTTPS/localhost 为 sha256，局域网 HTTP 回退 fnv）
 * @returns {'sha256'|'fnv'}
 */
export function getActiveHashMode() {
    return globalThis.crypto?.subtle?.digest ? 'sha256' : 'fnv';
}

/**
 * 校验缓存哈希字符串是否符合指定的算法模式
 * @param {string} hash
 * @param {'sha256'|'fnv'|'any'} [mode='any']
 * @returns {boolean}
 */
export function isHashMatchingMode(hash, mode = 'any') {
    const h = String(hash || '').trim().toLowerCase();
    if (!h) return false;
    if (mode === 'sha256') return /^[0-9a-f]{64}$/.test(h);
    if (mode === 'fnv') return /^fnv:\d+:[0-9a-f]{16}$/.test(h);
    return true;
}

/**
 * 确定性 FNV-1a 64bit 回退指纹（与 Chatu8ChatMigrator 历史缓存格式严格一致）
 * @param {Uint8Array|ArrayBuffer} bytes
 * @returns {string}
 */
export function computeFnvFingerprintFromBytes(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < arr.length; i++) {
        h1 ^= arr[i];
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= arr[i] ^ (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    return `fnv:${arr.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 计算 Blob 的内容指纹（优先 SHA-256，无 crypto.subtle 时统一回退 FNV）
 * @param {Blob} blob
 * @returns {Promise<string>}
 */
export async function computeBlobFingerprint(blob) {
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
    return computeFnvFingerprintFromBytes(new Uint8Array(buf));
}

/**
 * 基于真实磁盘文件列表过滤并校验 contentHashes 映射：
 * - 仅保留指向磁盘上仍真实存在的 ccore_images/ 文件且符合 hashMode 的哈希（防止陈旧/跨算法索引误判）
 * - 返回尚未建立有效哈希映射的磁盘图片路径列表，供前端按需补算
 * @param {Record<string, string>} contentHashes
 * @param {string[]} diskPaths
 * @param {{ hashMode?: 'sha256'|'fnv'|'any' }} [options]
 * @returns {{ hashToPath: Map<string, string>, diskSet: Set<string>, unhashedDiskPaths: string[] }}
 */
export function filterValidCcoreHashMap(contentHashes = {}, diskPaths = [], { hashMode = 'any' } = {}) {
    const diskSet = new Set();
    for (const raw of (Array.isArray(diskPaths) ? diskPaths : [])) {
        const clean = normalizeMediaPath(raw);
        if (clean) diskSet.add(clean);
    }

    const hashToPath = new Map();
    const hashedPathSet = new Set();
    if (contentHashes && typeof contentHashes === 'object') {
        for (const [rawHash, rawPath] of Object.entries(contentHashes)) {
            const hash = String(rawHash || '').trim().toLowerCase();
            const cleanPath = normalizeMediaPath(rawPath);
            if (!hash || !cleanPath) continue;
            if (!isHashMatchingMode(hash, hashMode)) continue;
            if (!diskSet.has(cleanPath)) continue;
            if (!hashToPath.has(hash)) {
                hashToPath.set(hash, cleanPath);
            }
            hashedPathSet.add(cleanPath);
        }
    }

    const unhashedDiskPaths = [];
    for (const p of diskSet) {
        if (!hashedPathSet.has(p)) {
            unhashedDiskPaths.push(p);
        }
    }

    return { hashToPath, diskSet, unhashedDiskPaths };
}

/**
 * 从智绘姬配置对象中提取所有可查重清理的图片候选（跳过任何指向 ccore_images/ 的路径）
 * @param {Object|null} chatu8Config
 * @param {{ includeChat?: boolean, includeConfig?: boolean }} [options]
 * @returns {{ candidates: Array<Object>, stats: { chatCount: number, configCount: number, skippedCcorePath: number } }}
 */
export function extractChatu8ImageCandidates(chatu8Config, {
    includeChat = true,
    includeConfig = true,
} = {}) {
    const candidates = [];
    let chatCount = 0;
    let configCount = 0;
    let skippedCcorePath = 0;

    if (!chatu8Config || typeof chatu8Config !== 'object') {
        return { candidates, stats: { chatCount, configCount, skippedCcorePath } };
    }

    if (includeChat) {
        const storage = (chatu8Config.jiuguanStorage && typeof chatu8Config.jiuguanStorage === 'object')
            ? chatu8Config.jiuguanStorage
            : {};
        const byPath = new Map();

        for (const [md5Key, entry] of Object.entries(storage)) {
            if (!entry || !Array.isArray(entry.images)) continue;
            const fullPrompt = String(entry.change || '').trim();
            const promptPreview = fullPrompt.slice(0, 80);

            for (const im of entry.images) {
                if (!im || typeof im !== 'object') continue;
                const cleanPath = normalizeMediaPath(im.path);
                if (!cleanPath) continue;
                if (isInsideCcoreImages(cleanPath)) {
                    skippedCcorePath += 1;
                    continue;
                }

                const imgDate = Number(im.date) || 0;
                const imgYushe = String(im?.genParams?.yushe || '').trim();

                let rec = byPath.get(cleanPath);
                if (!rec) {
                    rec = {
                        id: `chat:${cleanPath}`,
                        kind: 'chat',
                        path: cleanPath,
                        thumbnailPaths: [],
                        uuids: [],
                        md5Keys: [],
                        promptPreview,
                        prompt: fullPrompt,
                        date: imgDate,
                        yushe: imgYushe,
                    };
                    byPath.set(cleanPath, rec);
                }

                const cleanThumb = normalizeMediaPath(im.thumbnail_path);
                if (cleanThumb && !isInsideCcoreImages(cleanThumb) && !rec.thumbnailPaths.includes(cleanThumb)) {
                    rec.thumbnailPaths.push(cleanThumb);
                }
                const uuid = String(im.uuid || '').trim();
                if (uuid && !rec.uuids.includes(uuid)) {
                    rec.uuids.push(uuid);
                }
                if (md5Key && !rec.md5Keys.includes(md5Key)) {
                    rec.md5Keys.push(md5Key);
                }
                if (!rec.promptPreview && promptPreview) {
                    rec.promptPreview = promptPreview;
                }
                if (!rec.prompt && fullPrompt) {
                    rec.prompt = fullPrompt;
                }
                if (imgDate > rec.date) {
                    rec.date = imgDate;
                }
                if (!rec.yushe && imgYushe) {
                    rec.yushe = imgYushe;
                }
            }
        }

        for (const rec of byPath.values()) {
            candidates.push(rec);
            chatCount += 1;
        }
    }

    if (includeConfig) {
        const refsByConfigId = new Map();
        const addRef = (id, label) => {
            const key = String(id || '').trim();
            if (!key || !label) return;
            let list = refsByConfigId.get(key);
            if (!list) {
                list = [];
                refsByConfigId.set(key, list);
            }
            if (!list.includes(label)) list.push(label);
        };

        const charPresets = (chatu8Config.characterPresets && typeof chatu8Config.characterPresets === 'object')
            ? chatu8Config.characterPresets
            : {};
        for (const [name, preset] of Object.entries(charPresets)) {
            for (const id of (Array.isArray(preset?.photoImageIds) ? preset.photoImageIds : [])) {
                addRef(id, `角色:${name}`);
            }
        }

        const outfitPresets = (chatu8Config.outfitPresets && typeof chatu8Config.outfitPresets === 'object')
            ? chatu8Config.outfitPresets
            : {};
        for (const [name, preset] of Object.entries(outfitPresets)) {
            for (const id of (Array.isArray(preset?.photoImageIds) ? preset.photoImageIds : [])) {
                addRef(id, `服装:${name}`);
            }
        }

        const yushe = (chatu8Config.yushe && typeof chatu8Config.yushe === 'object')
            ? chatu8Config.yushe
            : {};
        for (const [name, preset] of Object.entries(yushe)) {
            if (preset?.previewImageId) {
                addRef(preset.previewImageId, `画风:${name}`);
            }
        }

        const cfgStorage = (chatu8Config.configImageStorage && typeof chatu8Config.configImageStorage === 'object')
            ? chatu8Config.configImageStorage
            : {};
        for (const [configId, entry] of Object.entries(cfgStorage)) {
            const cleanPath = normalizeMediaPath(entry?.path);
            if (!cleanPath) continue;
            if (isInsideCcoreImages(cleanPath)) {
                skippedCcorePath += 1;
                continue;
            }
            candidates.push({
                id: `config:${configId}`,
                kind: 'config',
                configId,
                path: cleanPath,
                refLabels: refsByConfigId.get(configId) || [],
                date: Number(entry?.date) || 0,
            });
            configCount += 1;
        }
    }

    return {
        candidates,
        stats: { chatCount, configCount, skippedCcorePath },
    };
}

/**
 * 从智绘姬配置对象中安全移除单个已确认重复的图片引用，并返回需要物理删除的非 ccore_images 路径列表
 * @param {Object} chatu8Config
 * @param {Object} candidate
 * @returns {{ removedChatRefs: number, removedConfigEntry: boolean, removedPresetRefs: number, pathsToDelete: string[] }}
 */
export function removeChatu8CandidateFromConfig(chatu8Config, candidate) {
    let removedChatRefs = 0;
    let removedConfigEntry = false;
    let removedPresetRefs = 0;
    const rawPaths = [];

    if (!chatu8Config || typeof chatu8Config !== 'object' || !candidate || typeof candidate !== 'object') {
        return { removedChatRefs, removedConfigEntry, removedPresetRefs, pathsToDelete: [] };
    }

    if (candidate.kind === 'chat') {
        const storage = (chatu8Config.jiuguanStorage && typeof chatu8Config.jiuguanStorage === 'object')
            ? chatu8Config.jiuguanStorage
            : {};
        const targetPath = normalizeMediaPath(candidate.path);
        const keySet = new Set([
            ...(Array.isArray(candidate.md5Keys) ? candidate.md5Keys : []),
            ...Object.keys(storage),
        ]);

        for (const md5Key of keySet) {
            const entry = storage[md5Key];
            if (!entry || !Array.isArray(entry.images)) continue;

            const kept = [];
            for (const im of entry.images) {
                const p = normalizeMediaPath(im?.path);
                if (targetPath && p === targetPath) {
                    removedChatRefs += 1;
                    if (p) rawPaths.push(p);
                    const thumb = normalizeMediaPath(im?.thumbnail_path);
                    if (thumb) rawPaths.push(thumb);
                } else {
                    kept.push(im);
                }
            }

            if (kept.length !== entry.images.length) {
                if (kept.length === 0) {
                    delete storage[md5Key];
                } else {
                    entry.images = kept;
                    if (typeof entry.index === 'number' && entry.index >= kept.length) {
                        entry.index = Math.max(0, kept.length - 1);
                    }
                }
            }
        }
    } else if (candidate.kind === 'config') {
        const configId = String(candidate.configId || '').trim();
        if (configId) {
            for (const map of [chatu8Config.characterPresets, chatu8Config.outfitPresets]) {
                if (!map || typeof map !== 'object') continue;
                for (const preset of Object.values(map)) {
                    if (!preset || !Array.isArray(preset.photoImageIds)) continue;
                    const nextIds = preset.photoImageIds.filter(id => id !== configId);
                    if (nextIds.length !== preset.photoImageIds.length) {
                        removedPresetRefs += preset.photoImageIds.length - nextIds.length;
                        preset.photoImageIds = nextIds;
                        const maxIdx = Math.max(0, nextIds.length - 1);
                        if (typeof preset.selectedPhotoIndex === 'number') {
                            preset.selectedPhotoIndex = Math.min(Math.max(preset.selectedPhotoIndex, 0), maxIdx);
                        }
                        if (typeof preset.currentPhotoIndex === 'number') {
                            preset.currentPhotoIndex = Math.min(Math.max(preset.currentPhotoIndex, 0), maxIdx);
                        }
                    }
                }
            }

            if (chatu8Config.yushe && typeof chatu8Config.yushe === 'object') {
                for (const preset of Object.values(chatu8Config.yushe)) {
                    if (preset && preset.previewImageId === configId) {
                        delete preset.previewImageId;
                        removedPresetRefs += 1;
                    }
                }
            }

            if (chatu8Config.configImageStorage && typeof chatu8Config.configImageStorage === 'object') {
                const entry = chatu8Config.configImageStorage[configId];
                if (entry) {
                    if (entry.path) rawPaths.push(normalizeMediaPath(entry.path));
                    delete chatu8Config.configImageStorage[configId];
                    removedConfigEntry = true;
                }
            }
        }
    }

    const seen = new Set();
    const pathsToDelete = [];
    for (const p of rawPaths) {
        const clean = normalizeMediaPath(p);
        if (!clean || isInsideCcoreImages(clean) || seen.has(clean)) continue;
        seen.add(clean);
        pathsToDelete.push(clean);
    }

    return {
        removedChatRefs,
        removedConfigEntry,
        removedPresetRefs,
        pathsToDelete,
    };
}
