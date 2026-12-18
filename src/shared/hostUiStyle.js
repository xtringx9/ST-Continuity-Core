// src/shared/hostUiStyle.js
// 加载宿主页共用低侵入样式（小 Cc / 大 Cc 胶囊框与按钮基础样式）。

import { extensionFolderPath } from '../singleton/configManager.js';

const HOST_UI_CSS_ID = 'ccore-host-ui-css';

/**
 * 确保宿主页共用 CSS 已注入到当前 document.head
 */
export function ensureHostUiCss() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(HOST_UI_CSS_ID)) return;
    const link = document.createElement('link');
    link.id = HOST_UI_CSS_ID;
    link.rel = 'stylesheet';
    link.href = `${extensionFolderPath}/assets/css/ccore-host-ui.css`;
    document.head.appendChild(link);
}
