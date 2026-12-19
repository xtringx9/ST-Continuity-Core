// src/shared/hostUiStyle.js
// 加载宿主页共用低侵入样式（小 Cc / 大 Cc 胶囊框与按钮基础样式）。

import { extensionFolderPath } from '../singleton/configManager.js';

const HOST_UI_CSS_ID = 'ccore-host-ui-css';

/**
 * 确保宿主页共用 CSS 已注入到指定文档（默认为当前 document.head）
 * @param {Document|null} [targetDoc]
 */
export function ensureHostUiCss(targetDoc = null) {
    const d = targetDoc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.head) return;
    if (d.getElementById(HOST_UI_CSS_ID)) return;
    const link = d.createElement('link');
    link.id = HOST_UI_CSS_ID;
    link.rel = 'stylesheet';
    const baseHref = typeof document !== 'undefined' ? document.baseURI : d.baseURI;
    link.href = new URL(`${extensionFolderPath}/assets/css/ccore-host-ui.css`, baseHref).href;
    d.head.appendChild(link);
}
