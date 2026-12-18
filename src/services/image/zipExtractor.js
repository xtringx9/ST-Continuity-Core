// src/services/image/zipExtractor.js
// 零依赖 ZIP / 图片响应解包工具（浏览器与 Node 18+ 通用）。
// NAI /ai/generate-image 返回 ZIP 二进制包，部分反代可能直接返回裸图。

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

/**
 * 将 Uint8Array 分块编码为 base64（兼容浏览器 btoa 与 Node Buffer）
 * @param {Uint8Array} uint8Array
 * @returns {string}
 */
export function bytesToBase64(uint8Array) {
    const bytes = uint8Array instanceof Uint8Array ? uint8Array : new Uint8Array(uint8Array);
    if (typeof Buffer !== 'undefined' && typeof btoa !== 'function') {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

/**
 * 将 base64（支持含 data: 前缀）解码为 Uint8Array
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToBytes(base64) {
    const str = String(base64 || '').trim();
    const commaIdx = str.indexOf(',');
    const pure = (commaIdx !== -1 && /^data:/i.test(str.slice(0, commaIdx)))
        ? str.slice(commaIdx + 1).trim()
        : str;
    if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
        const buf = Buffer.from(pure, 'base64');
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const binary = atob(pure);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        out[i] = binary.charCodeAt(i);
    }
    return out;
}

/**
 * 通过文件头魔数识别图片格式
 * @param {Uint8Array} bytes
 * @returns {'png'|'jpeg'|'webp'|null}
 */
export function detectImageFormat(bytes) {
    if (!bytes || bytes.length < 12) return null;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
        && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) {
        return 'png';
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'jpeg';
    }
    // WEBP: RIFF....WEBP
    if (
        bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
        return 'webp';
    }
    return null;
}

function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error('无效的二进制输入');
}

function utf8Decode(bytes) {
    try {
        return new TextDecoder('utf-8').decode(bytes);
    } catch {
        let s = '';
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return s;
    }
}

async function inflateRawBytes(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
        throw new Error('当前运行环境不支持 DecompressionStream，无法解压 ZIP');
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
}

/**
 * 从 ZIP 缓冲中提取图片条目（经由 Central Directory 读取可靠元信息，兼容 bit 3 Data Descriptor）
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @returns {Promise<{ bytes: Uint8Array, format: 'png'|'jpeg'|'webp', filename: string }>}
 */
export async function extractImageFromZip(arrayBuffer) {
    const bytes = toUint8Array(arrayBuffer);
    if (bytes.length < 22) {
        throw new Error('ZIP 数据过短，无法解析');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 从末尾倒查 End of Central Directory (0x06054b50)
    const minSearchOffset = Math.max(0, bytes.length - 65557);
    let eocdOffset = -1;
    for (let pos = bytes.length - 22; pos >= minSearchOffset; pos--) {
        if (view.getUint32(pos, true) === EOCD_SIG) {
            eocdOffset = pos;
            break;
        }
    }
    if (eocdOffset === -1) {
        throw new Error('未找到有效的 ZIP End of Central Directory 签名');
    }

    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (cdOffset >= bytes.length) {
        throw new Error('ZIP Central Directory 偏移越界');
    }

    // 解析 Central Directory 条目
    const entries = [];
    let cursor = cdOffset;
    for (let i = 0; i < totalEntries && cursor + 46 <= eocdOffset; i++) {
        if (view.getUint32(cursor, true) !== CD_SIG) {
            throw new Error(`ZIP Central Directory 条目签名异常（index=${i}）`);
        }
        const compressionMethod = view.getUint16(cursor + 10, true);
        const compressedSize = view.getUint32(cursor + 20, true);
        const uncompressedSize = view.getUint32(cursor + 24, true);
        const fileNameLen = view.getUint16(cursor + 28, true);
        const extraLen = view.getUint16(cursor + 30, true);
        const commentLen = view.getUint16(cursor + 32, true);
        const localHeaderOffset = view.getUint32(cursor + 42, true);

        const nameStart = cursor + 46;
        const fileName = utf8Decode(bytes.subarray(nameStart, nameStart + fileNameLen));
        cursor = nameStart + fileNameLen + extraLen + commentLen;

        if (!fileName || fileName.endsWith('/') || fileName.startsWith('__MACOSX/')) {
            continue;
        }
        entries.push({
            fileName,
            compressionMethod,
            compressedSize,
            uncompressedSize,
            localHeaderOffset,
        });
    }

    if (entries.length === 0) {
        throw new Error('ZIP 归档中未包含有效文件');
    }

    // 优先选择常见图片扩展名，否则回退第一个有效条目
    const target = entries.find(e => IMAGE_EXT_RE.test(e.fileName)) || entries[0];
    const lfh = target.localHeaderOffset;
    if (lfh + 30 > bytes.length || view.getUint32(lfh, true) !== LFH_SIG) {
        throw new Error(`ZIP Local File Header 无效: ${target.fileName}`);
    }

    const localNameLen = view.getUint16(lfh + 26, true);
    const localExtraLen = view.getUint16(lfh + 28, true);
    const dataStart = lfh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + target.compressedSize;
    if (dataEnd > bytes.length) {
        throw new Error(`ZIP 条目数据越界: ${target.fileName}`);
    }

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    let fileBytes;
    if (target.compressionMethod === 0) {
        fileBytes = compressedSlice.slice();
    } else if (target.compressionMethod === 8) {
        fileBytes = await inflateRawBytes(compressedSlice);
    } else {
        throw new Error(`不支持的 ZIP 压缩方式 (${target.compressionMethod}): ${target.fileName}`);
    }

    const detected = detectImageFormat(fileBytes);
    let format = detected;
    if (!format) {
        const extMatch = target.fileName.match(IMAGE_EXT_RE);
        if (extMatch) {
            format = extMatch[1].toLowerCase() === 'jpg' ? 'jpeg' : extMatch[1].toLowerCase();
        }
    }
    if (!format) {
        throw new Error(`ZIP 条目不是有效的 PNG/JPEG/WEBP 图片: ${target.fileName}`);
    }

    return {
        bytes: fileBytes,
        format,
        filename: target.fileName,
    };
}

/**
 * 解析 NAI/反代响应体：支持裸图直接返回或 ZIP 压缩包返回
 * @param {ArrayBuffer|Uint8Array} arrayBuffer
 * @returns {Promise<{ bytes: Uint8Array, format: 'png'|'jpeg'|'webp', filename: string }>}
 */
export async function extractImageFromResponse(arrayBuffer) {
    const bytes = toUint8Array(arrayBuffer);
    const directFormat = detectImageFormat(bytes);
    if (directFormat) {
        return {
            bytes,
            format: directFormat,
            filename: `image.${directFormat}`,
        };
    }

    // 检查是否可能是 ZIP（Local File Header 'PK\x03\x04' 或存在 EOCD）
    const looksLikeZip = bytes.length >= 22 && (
        (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)
        || bytes.includes(0x50)
    );
    if (looksLikeZip) {
        try {
            return await extractImageFromZip(bytes);
        } catch (zipErr) {
            const snippet = utf8Decode(bytes.subarray(0, Math.min(bytes.length, 200))).trim();
            if (snippet && !snippet.startsWith('PK')) {
                throw new Error(`响应不是有效的图片或 ZIP (${zipErr.message})；响应片段: ${snippet}`);
            }
            throw zipErr;
        }
    }

    const snippet = utf8Decode(bytes.subarray(0, Math.min(bytes.length, 200))).trim();
    throw new Error(`无法识别的生图响应格式${snippet ? `：${snippet}` : ''}`);
}
