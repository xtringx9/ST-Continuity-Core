// src/shared/iframeThemeSync.js
// 将 SillyTavern 主文档的主题样式继承到 iframe 内
//
// iframe 是独立 document，无法自动继承父文档的 CSS 变量。
// 本模块在 iframe 加载时读取 ST 主文档的主题变量，注入到 iframe :root。
// 目前仅用于消息内 iframe（iframeRenderer）继承 ST 字体颜色。

/**
 * 要从 SillyTavern 主文档继承到 iframe 的 CSS 变量列表
 *
 * 【如需继承更多 ST 变量，在此处取消注释或添加变量名即可】
 * 变量值在 iframe 加载时从父文档 getComputedStyle(document.documentElement) 读取。
 *
 * ST 主要主题变量（定义于 style.css :root）：
 *   --SmartThemeBodyColor      文字色（ST body color = SmartThemeBodyColor）
 *   --SmartThemeBlurTintColor   body 背景色
 *   --SmartThemeEmColor         强调色（斜体/em）
 *   --SmartThemeQuoteColor      引用色
 *   --SmartThemeBorderColor     边框色
 *   --SmartThemeShadowColor     阴影色（text-shadow 用）
 *   --mainFontFamily            主字体
 *   --mainFontSize              主字号
 *   --shadowWidth               阴影宽度
 *   --monoFontFamily            等宽字体
 */
const INHERITED_ST_VARS = [
    '--SmartThemeBodyColor',        // 文字色（目前仅需此项）
    // '--SmartThemeBlurTintColor', // body 背景色
    // '--SmartThemeEmColor',       // 强调色
    '--SmartThemeQuoteColor',        // 引用色（var-change 新值高亮色）
    // '--SmartThemeBorderColor',   // 边框色
    // '--SmartThemeShadowColor',   // 阴影色
    // '--mainFontFamily',          // 主字体
    // '--mainFontSize',            // 主字号
    // '--shadowWidth',             // 阴影宽度
    // '--monoFontFamily',          // 等宽字体
];

/**
 * 项目 themes.css 变量 → ST 变量的映射
 *
 * 【如需让 iframe 内项目变量跟随 ST，在此处取消注释或添加映射】
 * 默认全部注释：消息内 iframe（iframeRenderer）直接用 ST 变量，不走项目 themes.css。
 * IframeModal 不调用本模块。
 */
const ST_TO_PROJECT_MAP = {
    // '--text-primary': 'var(--SmartThemeBodyColor)',
    // '--bg-app': 'var(--SmartThemeBlurTintColor)',
    // '--border-color': 'var(--SmartThemeBorderColor)',
    // '--font-main': 'var(--mainFontFamily)',
};

/**
 * 将 ST 主题样式同步到 iframe
 *
 * 在 iframe.onload 时调用。读取父文档的 ST 主题变量注入 iframe :root。
 *
 * @param {HTMLIFrameElement} iframe
 * @param {Object} [opts]
 * @param {boolean} [opts.inheritBackground=false] - 是否设 iframe body 背景跟随 ST
 *        （消息内透明 iframe 保持 false）
 */
export function syncStThemeToIframe(iframe, opts = {}) {
    const { inheritBackground = false } = opts;
    const doc = iframe.contentDocument;
    if (!doc || !doc.head) return;

    const rootStyle = window.getComputedStyle(document.documentElement);

    // 1. 收集 ST 变量值（从父文档读取）
    const stDecls = [];
    for (const v of INHERITED_ST_VARS) {
        const val = rootStyle.getPropertyValue(v).trim();
        if (val) stDecls.push(`    ${v}: ${val};`);
    }

    // 2. 项目变量 → ST 变量映射
    const mapDecls = [];
    for (const [projVar, stRef] of Object.entries(ST_TO_PROJECT_MAP)) {
        mapDecls.push(`    ${projVar}: ${stRef};`);
    }

    // 3. body 基础样式兜底（目前仅文字色）
    const bodyDecls = [
        '    color: var(--SmartThemeBodyColor);',
        // '    font-family: var(--mainFontFamily);',
        // '    font-size: var(--mainFontSize);',
        // '    text-shadow: 0px 0px calc(var(--shadowWidth) * 1px) var(--SmartThemeShadowColor);',
    ];
    if (inheritBackground) {
        bodyDecls.push('    background-color: var(--SmartThemeBlurTintColor);');
    }

    const style = doc.createElement('style');
    style.id = 'ccore-st-theme-inherited';
    style.textContent = `:root {
${stDecls.join('\n')}
${mapDecls.join('\n')}
}
body {
${bodyDecls.join('\n')}
}`;

    // 移除旧注入（避免 iframe 复用时重复堆积）
    doc.getElementById('ccore-st-theme-inherited')?.remove();
    doc.head.appendChild(style);
}

// ============================================================================
// 面板专用继承（仅供「生成内容总览」等独立面板使用）
//
// ⚠️ 与上面的 syncStThemeToIframe 完全独立：不修改 INHERITED_ST_VARS / ST_TO_PROJECT_MAP，
//    因此消息底部 iframe（iframeRenderer）的渲染结果不受任何影响。
// ============================================================================

/** 面板需要从 ST 主文档复制的主题变量（跨 document 不能用 var()，必须读计算值再写入） */
const PANEL_ST_VARS = [
    '--SmartThemeBodyColor',
    '--SmartThemeEmColor',
    '--SmartThemeUnderlineColor',
    '--SmartThemeQuoteColor',
    '--SmartThemeBlurTintColor',
    '--SmartThemeChatTintColor',
    '--SmartThemeUserMesBlurTintColor',
    '--SmartThemeBotMesBlurTintColor',
    '--SmartThemeBorderColor',
    '--SmartThemeShadowColor',
    '--mainFontFamily',
    '--mainFontSize',
    '--monoFontFamily',
];

/** 项目 token ← ST 变量映射（组件 CSS 不用改，颜色字体自动跟随 ST 主题） */
const PANEL_PROJECT_MAP = {
    '--bg-app': 'var(--SmartThemeBlurTintColor)',
    '--bg-panel': 'var(--SmartThemeBlurTintColor)',
    '--bg-nav': 'var(--SmartThemeBlurTintColor)',
    '--bg-card': 'var(--SmartThemeChatTintColor)',
    '--bg-input': 'var(--SmartThemeChatTintColor)',
    '--bg-hover': 'color-mix(in srgb, var(--SmartThemeBodyColor) 8%, transparent)',
    '--text-primary': 'var(--SmartThemeBodyColor)',
    '--text-secondary': 'var(--SmartThemeEmColor)',
    '--text-muted': 'color-mix(in srgb, var(--SmartThemeEmColor) 80%, transparent)',
    '--text-input': 'var(--SmartThemeBodyColor)',
    '--border-color': 'color-mix(in srgb, var(--SmartThemeBorderColor) 60%, transparent)',
    '--border-light': 'color-mix(in srgb, var(--SmartThemeBorderColor) 35%, transparent)',
    '--accent-color': 'var(--SmartThemeQuoteColor)',
    '--accent-hover': 'color-mix(in srgb, var(--SmartThemeQuoteColor) 80%, white)',
    '--accent-soft': 'color-mix(in srgb, var(--SmartThemeQuoteColor) 12%, transparent)',
    '--accent-soft-strong': 'color-mix(in srgb, var(--SmartThemeQuoteColor) 20%, transparent)',
    '--ring-accent': 'color-mix(in srgb, var(--SmartThemeQuoteColor) 35%, transparent)',
    '--font-main': 'var(--mainFontFamily)',
    '--font-mono': 'var(--monoFontFamily)',
};

/** 解析颜色串为 [r,g,b]（支持 rgb/rgba/#hex） */
function parseRgb(color) {
    const value = String(color || '').trim();
    const rgbMatch = value.match(/rgba?\(([^)]+)\)/i);
    if (rgbMatch) {
        const parts = rgbMatch[1].split(',').map(s => parseFloat(s.trim()));
        if (parts.length >= 3 && parts.every(Number.isFinite)) return [parts[0], parts[1], parts[2]];
    }
    const hex = value.replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) {
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
    return null;
}

/**
 * 按 ST 正文色亮度判定明暗：正文色偏亮 → ST 处于深色主题。
 * 用于 color-scheme，保证面板内原生 select/checkbox 不反色。
 */
function detectColorScheme(rootStyle) {
    const rgb = parseRgb(rootStyle.getPropertyValue('--SmartThemeBodyColor'));
    if (!rgb) return 'light';
    const [r, g, b] = rgb;
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.6 ? 'dark' : 'light';
}

/**
 * 把 ST 主题变量注入面板 iframe，并把项目 token 映射到 ST 变量。
 * 仅独立面板 / 阅读器正文区调用；消息内 iframe 请继续用 syncStThemeToIframe。
 *
 * 默认写到 `:root`（整面板继承）。传 scopeSelector 则只写到该选择器命中的元素上，
 * 变量只向其后代继承 —— 阅读器里用它把 ST 变量限制在正文容器，避免波及其它视图。
 *
 * @param {HTMLIFrameElement} iframe
 * @param {{scopeSelector?: string, styleId?: string, extraScope?: string, extraVars?: string[]}} [opts]
 *        extraScope/extraVars：额外把少量 ST 原始变量写到另一个选择器上（不写项目 token 映射），
 *        用于「选择器本身要用 ST 变量」的场景，避免把 --border-color 等映射一起外扩。
 */
export function syncStPanelTheme(iframe, { scopeSelector = ':root', styleId = 'ccore-st-panel-theme', extraScope = '', extraVars = [] } = {}) {
    const doc = iframe?.contentDocument;
    if (!doc || !doc.head) return;

    const rootStyle = window.getComputedStyle(document.documentElement);
    const stDecls = [];
    for (const name of PANEL_ST_VARS) {
        const val = rootStyle.getPropertyValue(name).trim();
        if (val && val !== 'initial') stDecls.push(`    ${name}: ${val};`);
    }
    const mapDecls = Object.entries(PANEL_PROJECT_MAP).map(([k, v]) => `    ${k}: ${v};`);
    const scheme = detectColorScheme(rootStyle);

    // 复用同一个 style 节点，主题变化时就地更新，避免重复堆积
    let style = doc.getElementById(styleId);
    if (!style) {
        style = doc.createElement('style');
        style.id = styleId;
        doc.head.appendChild(style);
    }
    style.textContent = `${scopeSelector} {
${stDecls.join('\n')}
${mapDecls.join('\n')}
    color-scheme: ${scheme};
}
${extraScope && extraVars.length
        ? `${extraScope} {
${extraVars.map((name) => `    ${name}: ${rootStyle.getPropertyValue(name).trim() || 'initial'};`).join('\n')}
}
`
        : ''}`;
}

/**
 * 监听 ST 主题变化并实时重注入（ST 换主题是改写 documentElement 的 inline style）。
 * @param {HTMLIFrameElement} iframe
 * @param {{interval?: number, scopeSelector?: string, styleId?: string}} [opts]
 * @returns {Function} dispose：断开监听（面板关闭/销毁时必须调用）
 */
export function watchStPanelTheme(iframe, { interval = 150, ...themeOpts } = {}) {
    let timer = null;
    const observer = new MutationObserver(() => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            timer = null;
            syncStPanelTheme(iframe, themeOpts);
        }, interval);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });

    return () => {
        if (timer) clearTimeout(timer);
        timer = null;
        observer.disconnect();
    };
}
