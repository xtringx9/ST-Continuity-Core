// userFileBridge.js
// 基于 ST 内置 /api/files 接口的「单文件 KV 存储」桥接。
//
// 为什么需要它：
//   ST 只有整份聊天文件的读写接口，任何写 chat_metadata 的操作都会触发整份 .jsonl 回写
//   （多标签页时可能把旧的聊天正文写回去）。本模块把扩展数据存成
//   data/default-user/user/files/ 下的独立小文件，读写都不碰聊天正文。
//
// 存储形态（一个 scope 一个文件）：
//   ccore_{scope_with_underscores}_store.json
//   { version: 1, updatedAt: 0, entries: { [key]: { value, updatedAt } } }
//   兼容旧版 ccore-{scope}-store.json：新文件 404 时自动读取旧文件并迁移写入新文件名。
//
// 作用域按文件名区分（memo / 未来其他功能各用一个文件），互不影响。

import { getRequestHeaders } from '../../../../../../script.js';
import { debugLog } from '../utils/logger.js';

const LOG_TAG = '[UserFileBridge]';
const STORE_VERSION = 1;

/**
 * 生成某个作用域的新版存储文件名（统一使用下划线）。
 * @param {string} scope 作用域名（小写字母/数字/连字符/下划线）
 * @returns {string}
 */
export function buildStoreFileName(scope) {
    const norm = String(scope || '').trim().replace(/-/g, '_');
    return `ccore_${norm}_store.json`;
}

/**
 * 生成旧版连字符存储文件名（仅用于兼容读取与自动迁移）。
 * @param {string} scope
 * @returns {string}
 */
export function buildLegacyStoreFileName(scope) {
    return `ccore-${String(scope || '').trim()}-store.json`;
}

async function fetchJsonFileText(name) {
    const response = await fetch(`/user/files/${encodeURIComponent(name)}`, {
        method: 'GET',
        cache: 'no-store',
    });
    if (response.status === 404) return { exists: false, text: '' };
    if (!response.ok) {
        throw new Error(`${LOG_TAG} 读取 ${name} 失败: HTTP ${response.status}`);
    }
    return { exists: true, text: await response.text() };
}

function emptyStore() {
    return { version: STORE_VERSION, updatedAt: 0, entries: {} };
}

function normalizeStore(raw) {
    if (!raw || typeof raw !== 'object') return emptyStore();
    const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
    return {
        version: Number.isFinite(raw.version) ? raw.version : STORE_VERSION,
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
        entries,
    };
}

/** UTF-8 安全地转 base64（ST 的 upload 接口要求 base64） */
function encodeBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/**
 * 读取整个 store。
 * 文件不存在（404）返回空 store；其他异常抛出，由调用方决定降级策略
 * （不能静默当成空 store，否则后续写入会抹掉已有数据）。
 * @param {string} scope
 * @returns {Promise<{version:number, updatedAt:number, entries:Object}>}
 */
export async function readStore(scope) {
    const name = buildStoreFileName(scope);
    const primary = await fetchJsonFileText(name);
    if (primary.exists) {
        if (!primary.text.trim()) return emptyStore();
        return normalizeStore(JSON.parse(primary.text));
    }

    const legacyName = buildLegacyStoreFileName(scope);
    if (legacyName !== name) {
        const legacy = await fetchJsonFileText(legacyName);
        if (legacy.exists) {
            if (!legacy.text.trim()) return emptyStore();
            const migrated = normalizeStore(JSON.parse(legacy.text));
            try {
                await writeStore(scope, migrated);
                debugLog(LOG_TAG, '已自动迁移旧版 KV 存储文件', { from: legacyName, to: name });
            } catch (err) {
                debugLog(LOG_TAG, '旧版 KV 存储文件自动迁移写入失败（保留旧文件）', { from: legacyName, to: name, err });
            }
            return migrated;
        }
    }
    return emptyStore();
}

/**
 * 写入整个 store（原子覆盖）。
 * @param {string} scope
 * @param {{version:number, updatedAt:number, entries:Object}} store
 */
export async function writeStore(scope, store) {
    const name = buildStoreFileName(scope);
    const response = await fetch('/api/files/upload', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            name,
            data: encodeBase64(JSON.stringify(store)),
        }),
    });
    if (!response.ok) {
        throw new Error(`${LOG_TAG} 写入 ${name} 失败: HTTP ${response.status}`);
    }
    debugLog(LOG_TAG, '已写入', { name, entries: Object.keys(store.entries).length });
}

/**
 * 读取未经 KV 包装的原始 JSON 文档（用于结构化的独立文件，如提示词库）。
 * 文件不存在（404）返回 null（由调用方判定为首次空数据）；其它异常/JSON 损坏抛出。
 * @param {string} scope
 * @returns {Promise<Object|null>}
 */
export async function readRawDocument(scope) {
    const name = buildStoreFileName(scope);
    const primary = await fetchJsonFileText(name);
    if (primary.exists) {
        if (!primary.text.trim()) return null;
        const parsed = JSON.parse(primary.text);
        if (!parsed || typeof parsed !== 'object') {
            throw new Error(`${LOG_TAG} 读取 ${name} 失败: 内容不是对象`);
        }
        return parsed;
    }

    const legacyName = buildLegacyStoreFileName(scope);
    if (legacyName !== name) {
        const legacy = await fetchJsonFileText(legacyName);
        if (legacy.exists) {
            if (!legacy.text.trim()) return null;
            const parsed = JSON.parse(legacy.text);
            if (!parsed || typeof parsed !== 'object') {
                throw new Error(`${LOG_TAG} 读取 ${legacyName} 失败: 内容不是对象`);
            }
            try {
                await writeRawDocument(scope, parsed);
                debugLog(LOG_TAG, '已自动迁移旧版原始文档', { from: legacyName, to: name });
            } catch (err) {
                debugLog(LOG_TAG, '旧版原始文档自动迁移写入失败（保留旧文件）', { from: legacyName, to: name, err });
            }
            return parsed;
        }
    }
    return null;
}

/**
 * 写入未经 KV 包装的原始 JSON 文档（串行化，原子覆盖）。
 * @param {string} scope
 * @param {Object} doc
 * @returns {Promise<void>}
 */
export function writeRawDocument(scope, doc) {
    return enqueue(async () => {
        const name = buildStoreFileName(scope);
        const response = await fetch('/api/files/upload', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                name,
                data: encodeBase64(JSON.stringify(doc)),
            }),
        });
        if (!response.ok) {
            throw new Error(`${LOG_TAG} 写入 ${name} 失败: HTTP ${response.status}`);
        }
        debugLog(LOG_TAG, '已写入原始文档', { name });
    });
}

/** 串行化写入，避免同一页面内并发 read-modify-write 互相覆盖 */
let writeQueue = Promise.resolve();

function enqueue(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch(() => {});
    return run;
}

/**
 * 读取某个 key 的值。
 * @param {string} scope
 * @param {string} key
 * @returns {Promise<*|null>} 不存在返回 null
 */
export async function getEntry(scope, key) {
    const store = await readStore(scope);
    const entry = store.entries[key];
    return entry && 'value' in entry ? entry.value : null;
}

/**
 * 写入某个 key（读-改-写）。若已有条目更新时间更晚，则保留旧值。
 * @param {string} scope
 * @param {string} key
 * @param {*} value
 * @param {{ updatedAt?: number }} [opts]
 * @returns {Promise<*>} 最终生效的值
 */
export function upsertEntry(scope, key, value, { updatedAt } = {}) {
    const stamp = Number.isFinite(updatedAt) ? updatedAt : Date.now();
    return enqueue(async () => {
        const store = await readStore(scope);
        const prev = store.entries[key];
        if (prev && Number.isFinite(prev.updatedAt) && prev.updatedAt > stamp) {
            return prev.value;
        }
        store.entries[key] = { value, updatedAt: stamp };
        store.updatedAt = Math.max(store.updatedAt || 0, stamp);
        await writeStore(scope, store);
        return value;
    });
}

/**
 * 删除某个 key（读-改-写）。
 * @param {string} scope
 * @param {string} key
 */
export function deleteEntry(scope, key) {
    return enqueue(async () => {
        const store = await readStore(scope);
        if (!(key in store.entries)) return false;
        delete store.entries[key];
        store.updatedAt = Date.now();
        await writeStore(scope, store);
        return true;
    });
}

/** 列出某个作用域的全部条目（重映射/清理 UI 用） */
export async function listEntries(scope) {
    const store = await readStore(scope);
    return store.entries;
}
