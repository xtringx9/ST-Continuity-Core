import { IframeModal } from '../../shared/IframeModal.js';
import configManager from '../../singleton/configManager.js';
import { initModuleEditor, syncModuleTheme } from '../module-editor/ModuleEditor.js';
import { refreshCharacterBinding } from '../module-editor/CharacterBinding.js';
import { initImageStudio, syncNaiTheme, syncNaiPresetData, switchImageStudioTab } from '../image-studio/ImageStudio.js';
import { initChatReader, syncChatReaderTheme } from '../chat-reader/ChatReader.js';
import { warnLog, infoLog } from '../../utils/logger.js';
import { openContextBottomAsModal, closeContextBottomModal, isInChatPage } from '../../core/contextBottomUI.js';
import { taskRegistry } from '../../core/taskRegistry.js';
import { getPendingCount, getRunningCount } from '../../services/moduleAiGenerator.js';
import { openPhoneModeModal } from '../../features/phone/phoneMode.js';
import { eventSource, event_types } from '../../../../../../../script.js';
import { getTheme } from '../../shared/themeScheme.js';
import { ensureHostUiCss } from '../../shared/hostUiStyle.js';
import { makeDraggable, applyFloatingPosition, rememberFloatingPosition, keepFloatingOnTop } from '../../shared/floatingDrag.js';
import { getPlaybackState, stopPlayback } from '../../services/voice/voicePlayer.js';

// 编辑器主题配色（与浮动 Cc 按钮的 [data-theme] 规则保持一致）
const ENTRY_THEME_PALETTE = {
    light: { bg: '#ffffff', text: '#333333', border: '#cccccc' },
    warm: { bg: '#fffdfa', text: '#2f2822', border: '#d8cbbd' },
    dark: { bg: '#202123', text: '#ffffff', border: 'rgba(128,128,128,0.5)' },
};

export class EntryButton {
    /**
     * @param {string} extensionPath - 插件的根目录路径 (e.g. /scripts/extensions/third-party/...)
     */
    constructor(extensionPath) {
        this.extensionPath = extensionPath;
        this.embeddedId = 'continuity-new-entry-btn';
        this.floatingId = 'continuity-new-fab-btn';
        // 编辑器 / 生成内容配置各自独立实例，均 keepAlive（关闭仅隐藏，保留未保存编辑）
        this.editorModal = new IframeModal();
        this.generatorModal = new IframeModal();
        this.naiPresetModal = new IframeModal();
        this.readerModal = new IframeModal();
        this._themeListener = null;
        this._activeMenu = null;
        this._activeTrigger = null;
        // 菜单展开期间监听 CHAT_CHANGED，进入/离开聊天时实时刷新按钮禁用状态
        this._menuChatChangedListener = null;
        // 任务计数角标（大 Cc 总任务数）
        this._taskBadgeListener = null;
        this._badgeBtn = null;
        this._openPromptLibListener = null;
        this._pendingEditorTab = '';
    }

    /**
     * 给主 Cc 按钮挂总任务数角标（大 Cc）
     * @param {HTMLElement} btn
     */
    _attachTaskBadge(btn) {
        this._badgeBtn = btn;
        // ⚠️ 只在 static 时才补 relative：浮动按钮是 position: fixed，
        //    这里若无条件写 relative 会把 fixed 覆盖成文档流定位，按钮直接跑到视口外（"看不到"）
        if (window.getComputedStyle(btn).position === 'static') {
            btn.style.position = 'relative';
        }
        // 移除旧角标
        btn.querySelector('.ccore-entry-task-badge')?.remove();
        const badge = document.createElement('span');
        badge.className = 'ccore-entry-task-badge';
        btn.appendChild(badge);

        const update = () => {
            // 未完成数 = running 任务 + 待处理(pending)记录（2026-08-18：处理完才算结束，失败也算处理完）
            // ⚠️ running 用 getRunningCount（基于 runningTasks，runId 唯一，并发多个各算一条）
            //   而不 taskRegistry.getTotalRunningCount——taskRegistry 按 chatKey::mesId::generatorName
            //   作 key，同楼层同 generator 并发会覆盖（并发 2 个只算 1）。
            const count = getRunningCount() + getPendingCount();
            if (count > 0) {
                badge.textContent = count > 99 ? '99+' : String(count);
                badge.style.display = 'block';
            } else {
                badge.style.display = 'none';
            }
        };
        update();

        if (this._taskBadgeListener) {
            window.removeEventListener(taskRegistry.TASK_UPDATE_EVENT, this._taskBadgeListener);
            window.removeEventListener('ccore-pending-cleared', this._taskBadgeListener);
        }
        this._taskBadgeListener = update;
        window.addEventListener(taskRegistry.TASK_UPDATE_EVENT, this._taskBadgeListener);
        window.addEventListener('ccore-pending-cleared', this._taskBadgeListener);
    }

    /**
     * 初始化并注入按钮
     */
    init() {
        // 移除旧按钮（防止重复或类型切换残留）
        this.remove();

        // 加载模态框所需的 CSS
        ensureHostUiCss(); this._loadModalCSS();
        this._injectButtonStyles();

        // 获取配置
        const config = configManager.getExtensionConfig();
        if (this._openPromptLibListener) {
            window.removeEventListener('ccore:open-prompt-library', this._openPromptLibListener);
        }
        this._openPromptLibListener = () => this._openModuleEditorAtTab('view-prompt-library');
        window.addEventListener('ccore:open-prompt-library', this._openPromptLibListener);
        if (this._phoneModeListener) {
            window.removeEventListener('ccore-phone-mode-changed', this._phoneModeListener);
        }
        this._phoneModeListener = () => this._updateMenuVisibility?.();
        window.addEventListener('ccore-phone-mode-changed', this._phoneModeListener);
        if (this._buttonTypeListener) {
            window.removeEventListener('ccore-button-type-changed', this._buttonTypeListener);
        }
        this._buttonTypeListener = () => this.init();
        window.addEventListener('ccore-button-type-changed', this._buttonTypeListener);
        if (this._modulesEnabledListener) {
            window.removeEventListener('ccore-modules-enabled-changed', this._modulesEnabledListener);
        }
        this._modulesEnabledListener = () => {
            this._updateMenuVisibility?.();
            if (!configManager.isModulesEnabled()) closeContextBottomModal();
        };
        window.addEventListener('ccore-modules-enabled-changed', this._modulesEnabledListener);
        if (this._imageConfigListener) {
            window.removeEventListener('ccore-image-config-changed', this._imageConfigListener);
        }
        this._imageConfigListener = () => {
            this._updateMenuVisibility?.();
            if (!configManager.isImageStudioAvailable()) {
                this.naiPresetModal?.close();
            } else if (this.naiPresetIframe?.contentDocument) {
                syncNaiPresetData(this.naiPresetIframe.contentDocument);
            }
        };
        window.addEventListener('ccore-image-config-changed', this._imageConfigListener);
        if (this._voiceConfigListener) {
            window.removeEventListener('ccore-voice-config-changed', this._voiceConfigListener);
        }
        this._voiceConfigListener = () => {
            this._updateMenuVisibility?.();
            if (!configManager.isImageStudioAvailable()) this.naiPresetModal?.close();
            if (this.naiPresetIframe?.contentDocument) {
                syncNaiPresetData(this.naiPresetIframe.contentDocument);
            }
        };
        window.addEventListener('ccore-voice-config-changed', this._voiceConfigListener);
        window.ccoreOpenMediaStudio = (tab = '', opts = {}) => this._openNaiPresetDrawer(tab, opts);
        window.ccoreOpenVoiceStudio = () => this._openNaiPresetDrawer('view-characters', { charTab: 'voice' });

        // 整插件总开关关闭时，一律不显示任何入口或独立按钮。
        if (!config.enabled) {
            return;
        }

        const buttonType = configManager.getModuleDomainConfig().buttonType || 'embedded';
        infoLog(`[EntryButton] 入口按钮类型: ${buttonType}`);

        if (buttonType === 'floating') {
            this._createFloatingButton();
        } else {
            this._createEmbeddedButton();
        }
    }

    /**
     * 移除按钮
     */
    remove() {
        this._closeMenu();
        // 清理可能由其他 EntryButton 实例遗留的菜单 DOM
        // （切换按钮类型时 extensionSettingsManager 会 new 新实例，旧实例的 _activeMenu 引用丢失）
        document.querySelectorAll('.continuity-entry-menu').forEach(el => el.remove());
        // 彻底销毁可能打开的编辑器 modal，避免 window 上的 message listener 持有引用导致 modal + iframe 无法 GC
        this.editorModal?.destroy();
        this.generatorModal?.destroy();
        this.naiPresetModal?.destroy();
        this.readerModal?.destroy();

        const embeddedBtn = document.getElementById(this.embeddedId);
        if (embeddedBtn) embeddedBtn.remove();

        const floatingBtn = document.getElementById(this.floatingId);
        if (floatingBtn) floatingBtn.remove();

        const standaloneNaiBtn = document.getElementById('continuity-nai-preset-standalone');
        if (standaloneNaiBtn) standaloneNaiBtn.remove();
        const standaloneReaderBtn = document.getElementById('continuity-reader-standalone');
        if (standaloneReaderBtn) standaloneReaderBtn.remove();

        if (this._themeListener) {
            window.removeEventListener('storage', this._themeListener);
            window.removeEventListener('continuity-theme-change', this._themeListener);
            this._themeListener = null;
        }
        if (this._taskBadgeListener) {
            window.removeEventListener(taskRegistry.TASK_UPDATE_EVENT, this._taskBadgeListener);
            window.removeEventListener('ccore-pending-cleared', this._taskBadgeListener);
            this._taskBadgeListener = null;
        }
        if (this._openPromptLibListener) {
            window.removeEventListener('ccore:open-prompt-library', this._openPromptLibListener);
            this._openPromptLibListener = null;
        }
        if (this._phoneModeListener) {
            window.removeEventListener('ccore-phone-mode-changed', this._phoneModeListener);
            this._phoneModeListener = null;
        }
        if (this._buttonTypeListener) {
            window.removeEventListener('ccore-button-type-changed', this._buttonTypeListener);
            this._buttonTypeListener = null;
        }
        if (this._modulesEnabledListener) {
            window.removeEventListener('ccore-modules-enabled-changed', this._modulesEnabledListener);
            this._modulesEnabledListener = null;
        }
        if (this._imageConfigListener) {
            window.removeEventListener('ccore-image-config-changed', this._imageConfigListener);
            this._imageConfigListener = null;
        }
        if (this._voiceConfigListener) {
            window.removeEventListener('ccore-voice-config-changed', this._voiceConfigListener);
            this._voiceConfigListener = null;
        }
        if (this._fabLayoutListener) {
            window.removeEventListener('resize', this._fabLayoutListener);
            window.removeEventListener('orientationchange', this._fabLayoutListener);
            this._fabLayoutListener = null;
        }
        this._badgeBtn = null;
        this._openPromptLibListener = null;
        this._pendingEditorTab = '';
    }

    /**
     * 创建嵌入式按钮
     */
    _createEmbeddedButton() {
        // 寻找注入点：SillyTavern 的左侧发送按钮区域
        // 参考路径: #form_sheld > #send_form > #nonQRFormItems > #leftSendForm
        const targetContainer = document.querySelector('#form_sheld #send_form #nonQRFormItems #leftSendForm');

        if (!targetContainer) {
            warnLog('[Continuity] 无法找到按钮注入容器 (#leftSendForm)');
            return;
        }

        const btn = document.createElement('div');
        btn.id = this.embeddedId;

        // 使用 ST 的通用按钮类名，保持外观一致性
        btn.className = 'mes_text_paste ccore-host-sendbar-btn';
        btn.title = 'Continuity 菜单';

        // 简单的图标样式
        btn.innerHTML = 'Cc';
        btn.style.order = '9999'; // 样式由 ccore-host-ui.css .ccore-host-sendbar-btn 统一控制

        btn.addEventListener('click', () => {
            this._toggleMenu(btn);
        });

        targetContainer.appendChild(btn);
        this._attachTaskBadge(btn);
    }

    /**
     * 创建浮动式按钮
     */
    _createFloatingButton() {
        const btn = document.createElement('div');
        btn.id = this.floatingId;
        btn.innerHTML = 'Cc';

        // 初始化主题
        this._updateButtonTheme(btn);

        // 监听主题变化 (跨窗口/Iframe + 同窗口)
        this._themeListener = (e) => {
            if (e.type === 'storage' && e.key !== 'st_continuity_theme') return;
            this._updateButtonTheme(btn);
            this._updateMenuTheme();
        };
        window.addEventListener('storage', this._themeListener);
        window.addEventListener('continuity-theme-change', this._themeListener);

        btn.addEventListener('click', () => this._toggleMenu(btn));

        document.body.appendChild(btn);
        keepFloatingOnTop(btn);
        // 拖拽位置优先；没拖过则用默认定位，并把默认位置也记成页边锚点
        const restored = applyFloatingPosition(btn, 'cc-fab');
        // 拖动时让已展开的浮动菜单一起跟随
        makeDraggable(btn, 'cc-fab', { onDrag: () => this._syncFloatingMenuPosition(btn) });
        // 窗口缩放/横竖屏：始终按页边锚点重算（默认定位同样生效）
        if (!this._fabLayoutListener) {
            this._fabLayoutListener = () => {
                const el = document.getElementById(this.floatingId);
                if (!el) return;
                if (!applyFloatingPosition(el, 'cc-fab')) {
                    el.style.left = '';
                    this._positionFloatingButton(el);
                    rememberFloatingPosition(el, 'cc-fab');
                }
            };
            window.addEventListener('resize', this._fabLayoutListener);
            window.addEventListener('orientationchange', this._fabLayoutListener);
        }
        this._attachTaskBadge(btn);

        requestAnimationFrame(() => {
            // 首次创建（无保存位置）时，布局完成后算默认位置并记成锚点
            if (!restored) {
                this._positionFloatingButton(btn);
                rememberFloatingPosition(btn, 'cc-fab');
            }
            // 可见性自检：布局异常导致跑到视口外时回退到左下角（避免"按钮存在但看不到"）
            const r = btn.getBoundingClientRect();
            const outside = r.width === 0 || r.height === 0
                || r.bottom <= 0 || r.right <= 0
                || r.top >= window.innerHeight || r.left >= window.innerWidth;
            if (outside) {
                warnLog('[EntryButton] 浮动按钮位置异常，已回退到左下角', r);
                btn.style.left = '';
                btn.style.top = '';
                this._positionFloatingButton(btn);
                rememberFloatingPosition(btn, 'cc-fab');
            }
        });
    }

    /**
     * 浮动菜单跟随触发器（拖动浮动 Cc 时同步移动已展开的菜单）
     * @param {HTMLElement} trigger
     */
    _syncFloatingMenuPosition(trigger) {
        const menu = this._activeMenu;
        if (!menu || menu.style.position !== 'fixed') return;
        const rect = trigger.getBoundingClientRect();
        menu.style.left = `${rect.right + 4}px`;
        menu.style.top = `${rect.top}px`;
    }

    /**
     * 浮动按钮垂直避让：发送栏占据视口下半部分时抬到其上方，避免被输入区遮住。
     * 发送栏正常高度时保持原有 138px 观感（只抬不压）。
     * @param {HTMLElement} btn
     */
    _positionFloatingButton(btn) {
        const viewportH = window.innerHeight;
        const h = btn.offsetHeight || 30;
        const form = document.getElementById('send_form') || document.getElementById('form_sheld');
        let bottom = 138;
        if (form) {
            const rect = form.getBoundingClientRect();
            // 只认视口内、下半屏的发送栏；布局未就绪时 rect 可能在视口外，相减会得到异常值
            const usable = rect.height > 0 && rect.top > viewportH / 2 && rect.top < viewportH;
            if (usable) bottom = Math.max(bottom, viewportH - rect.top + 10);
        }
        bottom = Math.min(bottom, Math.max(10, viewportH - 50));
        // ⚠️ 只用 left/top：移动端 body 是 fixed 会让 html 高度塌成 0，
        // 此时 bottom 是相对「0 高的 html 盒子」算的，按钮会被顶到视口上方。
        const left = Math.max(8, 10);
        const top = Math.min(Math.max(8, viewportH - bottom - h), Math.max(8, viewportH - h - 8));
        btn.style.left = `${left}px`;
        btn.style.top = `${top}px`;
        btn.style.right = 'auto';
        btn.style.bottom = 'auto';
    }

    /**
     * 打开「智绘姬NAI预设切换」抽屉（左侧）。
     * 菜单项与独立按钮共用同一入口。
     */
    _openNaiPresetDrawer(targetTab = '', opts = {}) {
        this._ensureOnlyOneModal('nai-preset');
        const pageUrl = `${this.extensionPath}/src/features/image-studio/index.html`;
        this.naiPresetModal.open(pageUrl, '多媒体工作台', {
            variant: 'drawer-left',
            keepAlive: true,
            onLoad: (iframe) => {
                this.naiPresetIframe = iframe;
                const doc = iframe.contentDocument;
                if (doc) {
                    const closeBtn = doc.getElementById('close-btn');
                    if (closeBtn) {
                        closeBtn.addEventListener('click', () => this.naiPresetModal.close());
                    }
                    initImageStudio(doc);
                    if (targetTab) switchImageStudioTab(doc, targetTab, opts);
                }
            }
        });
        // keepAlive 重开不重新 onLoad，补取一次主题让抽屉与当前设置一致
        syncNaiTheme(this.naiPresetIframe?.contentDocument);
        // 同时重读智绘姬数据层（当前预设 / 列表），让外部改动即时反映到本页
        syncNaiPresetData(this.naiPresetIframe?.contentDocument);
        if (targetTab && this.naiPresetIframe?.contentDocument) {
            switchImageStudioTab(this.naiPresetIframe.contentDocument, targetTab, opts);
        }
    }

    /**
     * 创建独立「智绘姬NAI预设切换」按钮（插件总开关关闭、但本功能开启时）。
     * 显示在 Cc 原嵌入式位置（#leftSendForm），点击直接打开抽屉，不带 Cc 菜单。
     */
    _createStandaloneNaiPresetButton() {
        this._createStandaloneButton('continuity-nai-preset-standalone', 'fa-palette', '多媒体工作台', () => this._openNaiPresetDrawer());
    }

    /**
     * 创建独立「图文阅读器」按钮（插件总开关关闭、但本功能开启时）。
     */
    _createStandaloneReaderButton() {
        this._createStandaloneButton('continuity-reader-standalone', 'fa-book-open', '图文阅读器', () => this._handleMenuAction('reader'));
    }

    /**
     * 独立按钮通用工厂（插件总开关关闭时，各功能独立开启仍显示自己的按钮）。
     * @param {string} id 按钮元素 id
     * @param {string} iconClass FontAwesome 图标类
     * @param {string} title 提示文案
     * @param {Function} onClick 点击回调
     */
    _createStandaloneButton(id, iconClass, title, onClick) {
        const targetContainer = document.querySelector('#form_sheld #send_form #nonQRFormItems #leftSendForm');
        if (!targetContainer) {
            warnLog(`[Continuity] 无法找到独立按钮注入容器 (#leftSendForm)：${title}`);
            return;
        }

        const btn = document.createElement('div');
        btn.id = id;
        btn.className = 'mes_text_paste ccore-host-sendbar-btn';
        btn.title = title;
        btn.innerHTML = `<i class="fa-solid ${iconClass}"></i>`;
        btn.style.order = '9999';
        btn.addEventListener('click', onClick);
        targetContainer.appendChild(btn);
    }

    /**
     * 加载 IframeModal 所需的 CSS 文件
     */
    _loadModalCSS() {
        const cssId = 'st-continuity-modal-styles';
        if (document.getElementById(cssId)) {
            return; // 已加载
        }

        const link = document.createElement('link');
        link.id = cssId;
        link.rel = 'stylesheet';
        link.href = `${this.extensionPath}/src/features/module-editor/styles/modal.css`;

        document.head.appendChild(link);
    }

    /**
     * 更新按钮主题样式（方案名由 themeScheme 统一收敛）
     */
    _updateButtonTheme(btn) {
        btn.setAttribute('data-theme', getTheme());
    }

    /**
     * 浮动菜单配色：与浮动 Cc 按钮一致，跟随编辑器主题（light / warm / dark）
     */
    _updateMenuTheme() {
        const menu = this._activeMenu;
        if (!menu || menu.style.position !== 'fixed') return;
        const palette = ENTRY_THEME_PALETTE[getTheme()] || ENTRY_THEME_PALETTE.dark;
        menu.style.backgroundColor = palette.bg;
        menu.style.borderColor = palette.border;
        menu.style.color = palette.text;
        menu.setAttribute('data-theme', getTheme());
    }

    /**
     * 注入按钮样式 (支持响应式)
     */
    _injectButtonStyles() {
        const styleId = 'continuity-entry-btn-styles';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
            #${this.floatingId} {
                /* fixed：body 高度/滚动变化或移动端布局下 absolute 会按文档流定位而跑出视口 */
                position: fixed;
                bottom: 138px;
                left: 10px;
                width: 30px;
                height: 30px;
                border-radius: var(--ccore-host-radius, 6px);
                background-color: var(--ccore-host-bg, #202123);
                color: var(--ccore-host-text, #fff);
                border: 2px solid var(--ccore-host-cc-border);
                box-shadow: 0 2px 5px rgba(0,0,0,0.2);
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 13px;
                font-weight: bold;
                cursor: pointer;
                z-index: 3000;
                box-sizing: border-box;
                touch-action: none; /* 触摸拖拽时不被页面滚动抢走 */
                user-select: none;
                -webkit-user-select: none; /* 文本 "Cc"，避免拖动时变成选择文字 */
                transition: transform 0.2s ease, background-color 0.3s, color 0.3s, border-color 0.3s;
            }
            #${this.floatingId}:hover {
                transform: scale(1.1);
            }
            #${this.floatingId}[data-theme="light"] {
                background-color: #ffffff;
                color: #333333;
                border-color: #cccccc;
            }
            #${this.floatingId}[data-theme="warm"] {
                background-color: #fffdfa;
                color: #2f2822;
                border-color: #d8cbbd;
            }
            #${this.floatingId}[data-theme="dark"] {
                background-color: #202123;
                color: #ffffff;
                border-color: rgba(128,128,128,0.5);
            }
            @media (max-width: 768px) {
                #${this.floatingId} {
                    bottom: 150px;
                    left: 15px;
                }
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * 切换菜单显示
     */
    _toggleMenu(triggerBtn) {
        if (this._activeMenu) {
            this._closeMenu();
            return;
        }
        this._createMenu(triggerBtn);
    }

    /**
     * 创建并显示菜单（向右展开）
     *
     * 菜单容器有边框，内部按钮无边框，作为一个整体视觉组。
     * 高度对齐：触发器 30px（border-box 含 2px border），
     *   菜单 height:30px + box-sizing:border-box → 内容区 26px = 按钮 26x26
     */
    _createMenu(triggerBtn) {
        const menu = document.createElement('div');
        menu.className = 'continuity-entry-menu';

        // 嵌入式：菜单作为 #leftSendForm 的 flex 子元素，推开输入框避免覆盖
        // 浮动式：菜单 fixed 定位向右展开
        const isEmbedded = triggerBtn.id === this.embeddedId;

        const baseStyle = {
            display: 'flex',
            gap: '0',
            // 容器边框：与触发器边框样式一致，按钮作为整体
            border: '2px solid var(--ccore-host-cc-border)',
            borderRadius: 'var(--ccore-host-radius)',
            padding: '0',
            height: '30px', // 显式锁死，对齐触发器
            boxSizing: 'border-box',
        };

        if (isEmbedded) {
            Object.assign(menu.style, baseStyle, {
                width: 'auto', // inline 覆盖 #leftSendForm>div 的 width:var(--bottomFormBlockSize)
                marginLeft: '2px',
                order: '10000', // 排在 Cc 触发器(order:9999)之后，紧贴其右侧
                backgroundColor: 'transparent',
            });
        } else {
            const rect = triggerBtn.getBoundingClientRect();
            Object.assign(menu.style, baseStyle, {
                position: 'fixed',
                left: `${rect.right + 4}px`,
                top: `${rect.top}px`,
                zIndex: '2001',
            });
        }

        const items = [
            { action: 'editor', icon: 'fa-cog', title: '打开编辑器' },
            { action: 'reader', icon: 'fa-book-open', title: '图文阅读器' },
            { action: 'summary', icon: 'fa-table-list', title: '模块汇总' },
            { action: 'mobile', icon: 'fa-mobile-screen', title: '手机模式' },
            { action: 'history', icon: 'fa-clock-rotate-left', title: '生成记录' },
            { action: 'nai-preset', icon: 'fa-photo-film', title: '多媒体工作台' },
        ];

        items.forEach(item => {
            // 各功能未开启则不注入菜单项（门控在源头，与 nai-preset 同构）
            if (item.action === 'nai-preset' && !configManager.isImageStudioAvailable()) {
                return;
            }
            if (item.action === 'reader' && !configManager.isChatReaderEnabled()) {
                return;
            }
            if (item.action === 'summary' && !configManager.isModulesEnabled()) {
                return;
            }
            if (item.action === 'mobile' && !configManager.isPhoneModeEnabled()) {
                return;
            }
            const btn = document.createElement('div');
            btn.className = 'continuity-entry-menu-item';
            btn.dataset.action = item.action;
            btn.dataset.title = item.title;
            btn.innerHTML = `<i class="fa-solid ${item.icon}"></i>`;
            // 事件常驻绑定：点击/hover 时按当前禁用状态实时判断，
            // 使得进入聊天后无需重建菜单即可生效。
            btn.addEventListener('mouseenter', () => {
                if (btn.dataset.disabled === 'true') return;
                btn.style.backgroundColor = 'var(--ccore-host-hover-bg)';
            });
            btn.addEventListener('mouseleave', () => {
                btn.style.backgroundColor = '';
            });
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (btn.dataset.disabled === 'true') return;
                this._handleMenuAction(btn.dataset.action);
                // 不自动关闭：菜单保持展开，仅再次点击 Cc 触发器才收起
            });

            menu.appendChild(btn);
        });

        if (isEmbedded) {
            // 放回 #leftSendForm（Cc 按钮父容器），紧贴 Cc 按钮右侧像衍生
            // inline width:auto 覆盖 #leftSendForm>div 的固定正方形尺寸
            triggerBtn.parentElement.appendChild(menu);
        } else {
            document.body.appendChild(menu);
        }
        this._activeMenu = menu;
        this._activeTrigger = triggerBtn;
        // 浮动菜单与浮动 Cc 按钮同款主题底色（嵌入菜单保持透明、继承输入栏配色）
        this._updateMenuTheme();

        // 依据当前聊天状态设置各按钮的禁用样式
        this._refreshMenuItemsState();

        // 触发器激活样式（用 filter 避免主题色冲突）
        triggerBtn.style.filter = 'brightness(0.85)';

        // 菜单展开期间监听 CHAT_CHANGED：进入聊天后实时解禁按钮，
        // 无需再次折叠/展开。菜单关闭时（_closeMenu）会移除该监听。
        this._menuChatChangedListener = () => this._refreshMenuItemsState();
        eventSource.on(event_types.CHAT_CHANGED, this._menuChatChangedListener);

        // 菜单常驻：不注册外部点击/滚动/resize 关闭监听，
        // 仅再次点击 Cc 触发器（_toggleMenu）才会收起。
    }

    /**
     * 根据当前是否在聊天页，刷新菜单内各按钮的显隐状态。
     *
     * 依赖聊天数据的入口（汇总/手机）在非聊天页直接隐藏；全局工具（编辑器、
     * 生成记录、图文阅读器、NAI 预设）不受聊天页限制，始终显示。
     * 通过 dataset.disabled 标记，常驻的 click/hover 监听据此实时判断（hidden 时点击无效）。
     */
    _refreshMenuItemsState() {
        if (!this._activeMenu) return;
        const inChat = isInChatPage();
        this._activeMenu.querySelectorAll('.continuity-entry-menu-item').forEach(btn => {
            const action = btn.dataset.action;
            const title = btn.dataset.title || '';
            // 全局工具（不受聊天页限制）：editor / nai-preset / reader / history。
            // reader 有首页（角色→聊天选择）；history 是全局生成记录，均无需先打开聊天。
            const hidden = !inChat && action !== 'editor' && action !== 'nai-preset' && action !== 'reader' && action !== 'history';
            btn.dataset.disabled = hidden ? 'true' : 'false';
            btn.hidden = hidden;
            if (hidden) {
                btn.style.setProperty('display', 'none', 'important');
            } else {
                btn.style.removeProperty('display');
                btn.style.opacity = '';
                btn.style.cursor = 'pointer';
                btn.title = title;
            }
        });
    }

    /**
     * 关闭菜单
     */
    _closeMenu() {
        // 移除菜单展开期间的 CHAT_CHANGED 监听，避免泄漏
        if (this._menuChatChangedListener) {
            eventSource.removeListener(event_types.CHAT_CHANGED, this._menuChatChangedListener);
            this._menuChatChangedListener = null;
        }
        if (this._activeMenu) {
            this._activeMenu.remove();
            this._activeMenu = null;
        }
        // 恢复触发器样式
        if (this._activeTrigger) {
            this._activeTrigger.style.filter = '';
            this._activeTrigger = null;
        }
    }

    /**
     * 菜单项动作分发
     */
    _handleMenuAction(action) {
        switch (action) {
            case 'editor':
                this._handleClick();
                break;
            case 'reader': {
                this._ensureOnlyOneModal('reader');
                const pageUrl = `${this.extensionPath}/src/features/chat-reader/index.html`;
                this.readerModal.open(pageUrl, '图文阅读器', {
                    variant: 'drawer-left',
                    keepAlive: true,
                    onClose: () => {
                        if (getPlaybackState().sequence?.extraGenName) stopPlayback();
                    },
                    onLoad: (iframe) => {
                        this.readerIframe = iframe;
                        const doc = iframe.contentDocument;
                        if (doc) {
                            initChatReader(doc);
                            const closeBtn = doc.getElementById('close-btn');
                            if (closeBtn) {
                                closeBtn.addEventListener('click', () => this.readerModal.close());
                            }
                        }
                    }
                });
                // keepAlive 重开不重新 onLoad，补取一次主题
                syncChatReaderTheme(this.readerIframe?.contentDocument);
                // 重开时补一次初始化：同 doc 会走轻量刷新分支（回到首页 / 刷新番外与管理列表）
                const reopenDoc = this.readerIframe?.contentDocument;
                if (reopenDoc) initChatReader(reopenDoc);
                break;
            }
            case 'history':
                window.openGenerationRecords?.({ view: 'list' });
                break;
            case 'summary':
                this._ensureOnlyOneModal('summary');
                openContextBottomAsModal();
                break;
            case 'mobile':
                openPhoneModeModal(this.extensionPath);
                break;
            case 'nai-preset': {
                this._openNaiPresetDrawer();
                break;
            }
        }
    }

    /**
     * 确保同时只显示一个编辑器类 modal：打开 target 前先把另一个隐藏（keepAlive，不丢编辑）。
     * @param {'editor'|'generator'} target
     */
    _ensureOnlyOneModal(target) {
        if (target !== 'editor') this.editorModal.close();
        if (target !== 'generator') this.generatorModal.close();
        if (target !== 'nai-preset') this.naiPresetModal.close();
        if (target !== 'reader') this.readerModal.close();
        if (target !== 'summary') closeContextBottomModal();
    }

    /**
     * 处理点击事件（打开编辑器）
     */
    _openModuleEditorAtTab(targetView) {
        this._pendingEditorTab = targetView || '';
        this._ensureOnlyOneModal('editor');
        this._handleClick();
        if (this.editorIframe?.contentDocument && this._pendingEditorTab) {
            const tab = this._pendingEditorTab;
            this._pendingEditorTab = '';
            this.editorIframe.contentDocument.querySelector(`.main-nav .nav-item[data-target="${tab}"]`)?.click();
        }
    }

    /**
     * 刷新已展开菜单内的功能项显隐（不销毁按钮与已打开的 keepAlive 抽屉）。
     */
    _updateMenuVisibility() {
        if (!this._activeMenu || !this._activeTrigger) return;
        const trigger = this._activeTrigger;
        this._closeMenu();
        this._createMenu(trigger);
    }

    refreshMenu() {
        if (!configManager.isImageStudioAvailable()) {
            this.naiPresetModal?.close();
        } else if (this.naiPresetIframe?.contentDocument) {
            syncNaiPresetData(this.naiPresetIframe.contentDocument);
        }
        this._updateMenuVisibility();
    }

    _handleClick() {
        // 构建 HTML 文件的完整路径
        const pageUrl = `${this.extensionPath}/src/features/module-editor/index.html`;

        this.editorModal.open(pageUrl, 'Continuity Editor', {
            variant: 'drawer-left', // 显式指定样式，以后可以改成 'center' 或 'drawer-right'
            keepAlive: true,
            onLoad: (iframe) => {
                this.editorIframe = iframe;
                const doc = iframe.contentDocument;
                if (doc) {
                    // 初始化编辑器逻辑 (传入 iframe 的 document)
                    initModuleEditor(doc);

                    // 绑定内部关闭按钮
                    const closeBtn = doc.getElementById('close-btn');
                    if (closeBtn) {
                        closeBtn.addEventListener('click', () => this.editorModal.close());
                    }
                    if (this._pendingEditorTab) {
                        const tab = this._pendingEditorTab;
                        this._pendingEditorTab = '';
                        doc.querySelector(`.main-nav .nav-item[data-target="${tab}"]`)?.click();
                    }
                }
            }
        });
        // keepAlive 重开不重新 onLoad，补取一次主题让抽屉与当前设置一致
        syncModuleTheme(this.editorIframe?.contentDocument);
        // 重开时若停在角色绑定页，只重渲角色树（保留未保存编辑）
        if (this.editorIframe?.contentDocument) refreshCharacterBinding();
    }
}

let _singletonEntryButton = null;

export function getEntryButton(extensionPath) {
    if (!_singletonEntryButton) {
        _singletonEntryButton = new EntryButton(extensionPath);
    } else if (extensionPath) {
        _singletonEntryButton.extensionPath = extensionPath;
    }
    return _singletonEntryButton;
}
