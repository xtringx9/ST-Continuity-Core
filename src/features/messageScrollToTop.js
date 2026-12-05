// 消息跳转按钮（精简模式）
//
// 只保留「跳到本条消息」按钮：
//   - 按钮绝对定位在 .mes 内（随消息一起滚动），点击后交给浏览器 scrollIntoView
//   - 不做圆点导航、不做进度条、不做滚动监听，**不读取任何几何属性**
//   - 旧实现里每帧 getBoundingClientRect / 批量 offsetTop 会在 3 万节点的文档上
//     触发强制同步布局，是滚动卡顿和 pipeline 被打断的主因
//
// 导出与旧实现保持一致，调用方（extensionSettingsManager）无需改动。

import configManager from '../singleton/configManager.js';
import { debugLog } from '../utils/logger.js';
import { isInChatPage } from '../core/contextBottomUI.js';

const LOG_TAG = '[MessageScroll]';
const STYLE_ID = 'ccore-jump-btn-style';
const BUTTON_CLASS = 'ccore-jump-btn';
const BUTTON_MESID_ATTR = 'data-ccore-jump-mesid';

let chatObserver = null;
let debounceTimer = null;
let clickBound = false;

function getChatEl() {
    return document.getElementById('chat');
}

/**
 * 跳到指定消息：交给浏览器处理最近的滚动容器，避免手动读几何属性。
 * @param {Element} mesEl
 */
function jumpToMessage(mesEl) {
    const smooth = configManager.getStFeatureEnhanceConfig().scrollToTop?.smoothScroll !== false;
    mesEl.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
}

function onButtonClick(event) {
    const btn = event.target.closest?.(`.${BUTTON_CLASS}`);
    if (!btn) return;
    const mesEl = btn.closest('.mes');
    if (!mesEl) return;
    event.preventDefault();
    event.stopPropagation();
    jumpToMessage(mesEl);
}

/**
 * 为当前 DOM 中的每条消息补齐跳转按钮，并清理孤儿按钮。
 */
export function addScrollTopButtonsToAllMessages() {
    const chatEl = getChatEl();
    if (!chatEl) return;
    if (!isInChatPage()) {
        removeAllScrollTopButtons();
        return;
    }

    const mesEls = chatEl.querySelectorAll('.mes[mesid]');
    const alive = new Set();
    mesEls.forEach((mesEl) => {
        const mesid = mesEl.getAttribute('mesid');
        if (mesid === null) return;
        alive.add(mesid);
        if (mesEl.querySelector(`.${BUTTON_CLASS}`)) return;

        const btn = document.createElement('div');
        btn.className = `${BUTTON_CLASS} interactable`;
        btn.setAttribute(BUTTON_MESID_ATTR, mesid);
        btn.title = '跳到本条消息';
        btn.innerHTML = '<i class="fa-solid fa-arrow-up"></i>';
        mesEl.appendChild(btn);
    });

    // 清理已经不在 DOM 里的按钮（消息删除 / 重渲染残留）
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => {
        const mesid = btn.getAttribute(BUTTON_MESID_ATTR);
        if (mesid === null || !alive.has(mesid)) btn.remove();
    });
}

/**
 * 移除所有跳转按钮。
 */
export function removeAllScrollTopButtons() {
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => btn.remove());
}

/**
 * 初始化：根据开关决定是否注入按钮与监听。
 */
export function initMessageScrollToTop() {
    if (!configManager.getStFeatureEnhanceConfig().scrollToTop?.enabled) {
        removeMessageScrollToTop();
        return;
    }

    injectStyles();
    setupChatObserver();

    if (!clickBound) {
        document.addEventListener('click', onButtonClick, true);
        clickBound = true;
    }

    addScrollTopButtonsToAllMessages();
    debugLog(LOG_TAG, '消息跳转按钮已启用（精简模式）');
}

/**
 * 彻底移除：断开监听、解绑事件、删除所有按钮。
 */
export function removeMessageScrollToTop() {
    if (chatObserver) {
        chatObserver.disconnect();
        chatObserver = null;
    }
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    if (clickBound) {
        document.removeEventListener('click', onButtonClick, true);
        clickBound = false;
    }
    removeAllScrollTopButtons();
    document.getElementById(STYLE_ID)?.remove();
}

/**
 * 建立聊天 DOM 变更的 MutationObserver：消息增删 / 重渲染时补齐按钮。
 * subtree: true 是必要的——swipe、编辑会重建 .mes 内部节点，把按钮一起清掉。
 */
function setupChatObserver() {
    const chatEl = getChatEl();
    if (!chatEl) {
        setTimeout(setupChatObserver, 500);
        return;
    }
    if (chatObserver) chatObserver.disconnect();
    chatObserver = new MutationObserver(() => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            addScrollTopButtonsToAllMessages();
        }, 200);
    });
    chatObserver.observe(chatEl, { childList: true, subtree: true });
    addScrollTopButtonsToAllMessages();
}

function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
.${BUTTON_CLASS} {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 20px;
    height: 20px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
    background: var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0.35));
    color: var(--SmartThemeBodyColor, #ddd);
    font-size: 11px;
    opacity: 0.35;
    cursor: pointer;
    z-index: 5;
    transition: opacity 0.15s ease;
}
.${BUTTON_CLASS}:hover {
    opacity: 1;
}
`;
    document.head.appendChild(style);
}
