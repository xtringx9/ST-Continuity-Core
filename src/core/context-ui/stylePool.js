// 模块样式的注入去重工具。
// 背景：每个模块的 customStyles 都以 <style> 开头，内联渲染会按「楼层 × 模块」把同一份 CSS
// 重复插进主文档；消息底部 iframe 则会在同一个文档里留下多个 <style>。
// 这里提供两种去重：
//   - stripAndPoolStyles：主文档用。把 <style> 抽出来放进 head 里的共享池（同内容只注入一次）。
//   - mergeStyleTags：iframe 用。把同一个文档内的多个 <style> 合并成一个（内容相同的块只保留一份）。
// ⚠️ iframe 是独立文档，无法与主文档或其它 iframe 共享 CSSOM，所以走各自的合并。

const STYLE_TAG_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const POOL_ID = 'ccore-module-style-pool';

const injectedHashes = new Set();

/** 轻量文本签名（长度 + FNV-1a 32 位）。 */
function hashText(text) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return `${text.length}:${hash.toString(36)}`;
}

/**
 * 合并/去重 HTML 里的 `<style>` 块，返回 `{ html, cssList }`。
 * 相同内容的块只保留一份，顺序按首次出现。
 * @param {string} html
 * @returns {{html: string, cssList: string[]}}
 */
function splitStyles(html) {
    if (typeof html !== 'string' || html.indexOf('<style') === -1) {
        return { html, cssList: [] };
    }
    const seen = new Set();
    const cssList = [];
    const rest = html.replace(STYLE_TAG_RE, (_match, css) => {
        const hash = hashText(css);
        if (!seen.has(hash)) {
            seen.add(hash);
            cssList.push(css);
        }
        return '';
    });
    return { html: rest, cssList };
}

/**
 * 主文档渲染用：抽走 `<style>`，内容相同的只注入一次到 head 的共享池。
 * @param {string} html
 * @returns {string} 去掉 style 标签后的 HTML
 */
export function stripAndPoolStyles(html) {
    const { html: rest, cssList } = splitStyles(html);
    if (cssList.length === 0) return html;

    let pool = null;
    let pendingCss = '';
    for (const css of cssList) {
        const hash = hashText(css);
        if (injectedHashes.has(hash)) continue;
        injectedHashes.add(hash);
        pendingCss += `${css}\n`;
    }

    if (pendingCss) {
        pool = document.getElementById(POOL_ID);
        if (!pool) {
            pool = document.createElement('style');
            pool.id = POOL_ID;
            document.head.appendChild(pool);
        }
        pool.appendChild(document.createTextNode(pendingCss));
    }

    return rest;
}

/**
 * iframe 渲染用：把文档内的多个 `<style>` 合并成一个（相同内容只保留一份），放在 HTML 最前面。
 * @param {string} html
 * @returns {string}
 */
export function mergeStyleTags(html) {
    const { html: rest, cssList } = splitStyles(html);
    if (cssList.length === 0) return html;
    return `<style>${cssList.join('\n')}</style>${rest}`;
}

/**
 * 清空主文档样式池（切聊天 / 模块配置变化时调用，避免旧 CSS 累积）。
 */
export function resetModuleStylePool() {
    injectedHashes.clear();
    const pool = document.getElementById(POOL_ID);
    if (pool) pool.remove();
}
