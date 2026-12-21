// src/shared/IframeModal.js
// 通用 iframe 模态窗口：支持多实例（每次 new 即独立实例），同实例不重复 open

import { syncStPanelTheme, watchStPanelTheme } from './iframeThemeSync.js';

let modalCounter = 0;

export class IframeModal {
    constructor(options = {}) {
        modalCounter++;
        this.modalId = options.modalId || `st-continuity-iframe-modal-${modalCounter}`;
        this.iframeId = options.iframeId || `st-continuity-iframe-${modalCounter}`;
        this.containerClass = options.containerClass || 'st-continuity-iframe-container';
        this.backdrop = null;
        // 面板是否继承 ST 主题（仅显式传 inheritStTheme 的面板开启，默认关闭）
        this.inheritStTheme = false;
        this._themeDispose = null;
        this._hideTimer = null;
        this._removeTimer = null;
        this._isOpen = false;
        this.onClose = null;
    }

    /**
     * 打开 Iframe 模态窗口
     * @param {string|null} url - Iframe 要加载的 HTML 路径（与 srcdoc 二选一）
     * @param {string} title - (可选) 用于无障碍访问的标题
     * @param {Object} options - (可选) 配置项
     * @param {string} options.variant - 样式变体: 'drawer-left' (默认), 'drawer-right', 'center'
     * @param {function} options.onLoad - iframe 加载完成回调，参数为 iframe 元素
     * @param {string} options.srcdoc - HTML 字符串，用于 srcdoc 模式（与 url 二选一）
     * @param {boolean} options.inheritStTheme - 面板内部是否继承 ST 主题变量（默认 false）
     * @param {function} options.onClose - 关闭回调（点击遮罩 / close() / destroy() 时触发）
     */
    open(url, title = 'Continuity Editor', options = {}) {
        this.keepAlive = !!options.keepAlive;
        this.inheritStTheme = !!options.inheritStTheme;
        this.onClose = typeof options.onClose === 'function' ? options.onClose : null;
        // 同实例已存在：隐藏态则恢复显示（保留未保存编辑），否则不重复打开
        if (this.backdrop) {
            // 取消上一次关闭留下的隐藏/移除定时器，避免重开后又被定时器隐藏
            clearTimeout(this._hideTimer);
            clearTimeout(this._removeTimer);
            this._hideTimer = null;
            this._removeTimer = null;
            this._isOpen = true;
            this.backdrop.style.display = '';
            this.backdrop.style.pointerEvents = '';
            // 强制一次回流让 transition 从隐藏态起跑；直接加 open 避免 rAF 被同步重活拖住导致抽屉停在不可见态
            void this.backdrop.offsetWidth;
            this.backdrop.classList.add('open');
            // keepAlive 重开不会重新 onLoad，补一次主题同步
            this._applyPanelTheme();
            return;
        }
        this._isOpen = true;

        // 1. 创建遮罩层 (Backdrop)
        this.backdrop = document.createElement('div');
        this.backdrop.id = this.modalId;
        this.backdrop.classList.add('st-continuity-iframe-modal-backdrop');

        const variant = options.variant || 'drawer-left';
        this.backdrop.classList.add(variant);

        // 2. 创建 Iframe 容器
        const iframeContainer = document.createElement('div');
        iframeContainer.classList.add(this.containerClass);

        // 3. 创建 Iframe
        const iframe = document.createElement('iframe');
        iframe.id = this.iframeId;
        iframe.title = title;
        // 允许 iframe 内自动播放与读剪贴板（编辑器「试听/粘贴」按钮依赖；不显式声明时被 Permissions Policy 拦）
        iframe.setAttribute('allow', 'autoplay; clipboard-read; clipboard-write');

        // srcdoc 模式：注入 HTML 字符串；否则加载 url
        if (options.srcdoc) {
            iframe.srcdoc = options.srcdoc;
        } else {
            iframe.src = url;
        }

        // 手机模式：iframe 用父视口单位自适应（桌面居中、移动设备撑满），手机填满 iframe。
        // 关键：尺寸用父文档的 vw/vh（iframe 元素本身在父文档里），且不在 iframe 内用 vw/vh/fitContent，
        // 否则会与 iframe 自身尺寸形成循环；阴影放父容器且为圆角，避免被 iframe 矩形裁出直角黑角。
        if (options.phone) {
            Object.assign(iframeContainer.style, {
                width: 'fit-content',
                height: 'fit-content',
                background: 'transparent',
                overflow: 'visible',
                borderRadius: '61px',                       // 与手机壳外圆角一致 → 阴影为圆角，无直角黑角
                boxShadow: '0 30px 70px rgba(0, 0, 0, 0.5)', // 整机投影（因 border-radius 跟随为圆角）
            });
            Object.assign(iframe.style, {
                width: 'min(96vw, 440px)',
                height: 'min(94vh, 900px)',   // vh 兜底（旧浏览器，见下方 dvh 覆盖）
                maxWidth: '96vw',
                maxHeight: '94vh',
                border: 'none',
                display: 'block',
                background: 'transparent',
            });
            // 覆盖为动态视口：移动浏览器地址栏/底部栏会占掉部分 vh，94vh 超出可见区导致手机上下被遮挡；
            // dvh = 排除浏览器 UI 后的可见高度，随上下栏收起/展开实时适配。不支持 dvh 的浏览器忽略此行保留 vh。
            iframe.style.height = 'min(94dvh, 900px)';
            iframe.style.maxHeight = '94dvh';
        }
        // fitContent：容器随内容自适应（去除深色外框），iframe 先给定尺寸避免加载前塌陷
        else if (options.fitContent) {
            Object.assign(iframeContainer.style, {
                width: 'fit-content',
                height: 'fit-content',
                maxWidth: '95vw',
                maxHeight: '95vh',
                background: 'transparent',
                boxShadow: 'none',
                overflow: 'visible',   // 取消 modal.css .center 容器的 overflow:hidden，避免裁切手机黑边
                borderRadius: '0',     // 取消 .center 容器的 8px 圆角，与手机 61px 圆角统一、避免双层边缘
            });
            Object.assign(iframe.style, {
                width: '390px',
                height: '780px',
                border: 'none',
                display: 'block',
            });
            iframe.onload = () => this._fitToContent(iframe);
        } else {
            Object.assign(iframe.style, {
                width: '100%',
                height: '100%',
                border: 'none',
                display: 'block',
            });
            // 支持 onLoad 回调 (用于注入逻辑)
            if (typeof options.onLoad === 'function') {
                iframe.onload = () => options.onLoad(iframe);
            }
        }

        // 继承 ST 主题的面板：容器底色跟随 ST（modal.css 默认 #1a1b1e 在浅色主题下会露出深色边）
        if (this.inheritStTheme) {
            iframeContainer.style.backgroundColor = 'var(--SmartThemeBlurTintColor, #1a1b1e)';
            // 主题注入需等文档就绪；用 addEventListener 避免覆盖调用方自己的 onload
            iframe.addEventListener('load', () => this._applyPanelTheme());
        }

        // 4. 组装
        iframeContainer.appendChild(iframe);
        this.backdrop.appendChild(iframeContainer);
        document.body.appendChild(this.backdrop);

        // 5. 动画显示
        requestAnimationFrame(() => {
            this.backdrop.classList.add('open');
        });

        // 6. 点击遮罩关闭
        this.backdrop.addEventListener('click', (e) => {
            if (e.target === this.backdrop) {
                this.close();
            }
        });

        // 7. 监听来自 Iframe 的关闭消息（需带 modalId 匹配，否则关闭所有）
        window.addEventListener('message', this._handleMessage);
    }

    /**
     * 当前是否处于打开状态。
     */
    isOpen() {
        return !!(this.backdrop && this._isOpen);
    }

    /**
     * 关闭模态窗口
     *
     * keepAlive 模式：仅临时隐藏（display:none）而非销毁 iframe，
     * 以保留未保存的编辑状态；真正清理请用 destroy()。
     */
    close() {
        if (!this.backdrop || !this._isOpen) return;
        this._isOpen = false;

        clearTimeout(this._hideTimer);
        clearTimeout(this._removeTimer);
        this._hideTimer = null;
        this._removeTimer = null;

        this.backdrop.classList.remove('open');
        // 立即放开遮罩命中：淡出期间或主线程忙导致隐藏定时器延迟时，也不会挡住整页点击
        this.backdrop.style.pointerEvents = 'none';

        if (this.onClose) {
            try {
                this.onClose();
            } catch (e) {
                // 关闭回调异常不应阻断隐藏动画
            }
        }

        if (this.keepAlive) {
            // 临时隐藏而非销毁：保留 iframe DOM 与未保存编辑
            this._hideTimer = setTimeout(() => {
                this._hideTimer = null;
                if (this.backdrop) this.backdrop.style.display = 'none';
            }, 300); // 对应 transition 时间
            return;
        }

        // 等待动画结束后移除 DOM
        this._removeTimer = setTimeout(() => {
            this._removeTimer = null;
            if (this.backdrop && this.backdrop.parentNode) {
                this.backdrop.parentNode.removeChild(this.backdrop);
            }
            this.backdrop = null;
            window.removeEventListener('message', this._handleMessage);
            this._disposePanelTheme();
        }, 300); // 对应 transition 时间
    }

    /**
     * 继承 ST 主题的面板：注入变量并挂实时监听（仅执行一次监听）。
     */
    _applyPanelTheme() {
        if (!this.inheritStTheme || !this.backdrop) return;
        const iframe = this.backdrop.querySelector('iframe');
        if (!iframe) return;
        syncStPanelTheme(iframe);
        if (!this._themeDispose) {
            this._themeDispose = watchStPanelTheme(iframe);
        }
    }

    /** 断开主题监听（面板销毁/关闭时调用，避免 MutationObserver 泄漏） */
    _disposePanelTheme() {
        if (this._themeDispose) {
            this._themeDispose();
            this._themeDispose = null;
        }
    }

    /**
     * 彻底销毁模态窗口（移除 DOM + 解绑监听），用于按钮类型切换等需要 GC 的场景。
     */
    destroy() {
        const wasOpen = this._isOpen;
        this._isOpen = false;
        clearTimeout(this._hideTimer);
        clearTimeout(this._removeTimer);
        this._hideTimer = null;
        this._removeTimer = null;
        if (wasOpen && this.onClose) {
            try {
                this.onClose();
            } catch (e) {
                // 忽略关闭回调异常
            }
        }
        this.onClose = null;
        window.removeEventListener('message', this._handleMessage);
        this._disposePanelTheme();
        if (this.backdrop) {
            if (this.backdrop.parentNode) {
                this.backdrop.parentNode.removeChild(this.backdrop);
            }
            this.backdrop = null;
        }
    }

    /**
     * 内部消息处理
     */
    _handleMessage = (event) => {
        if (event.data && event.data.type === 'CLOSE_CONTINUITY_MODAL') {
            // 带 modalId 则只关匹配的实例，否则关所有（向后兼容）
            if (event.data.modalId && event.data.modalId !== this.modalId) return;
            this.close();
        }
    }

    /**
     * 使 iframe 尺寸贴合内容（fitContent 用）
     * 同域 srcdoc 可直接读取 contentDocument；内容变化时由 ResizeObserver 自动重适配。
     */
    _fitToContent(iframe) {
        try {
            const doc = iframe.contentDocument;
            if (!doc) return;
            // 优先测量 .phone-frame（含黑边，box-shadow 方案的黑边不计入 offset 会被裁），
            // 旧内容无 frame 时回退到 .phone / body
            const frame = doc.querySelector('.phone-frame');
            const phone = doc.querySelector('.phone');
            const ref = frame || phone || null;
            const w = ref ? ref.offsetWidth : doc.body.scrollWidth;
            const h = ref ? ref.offsetHeight : doc.body.scrollHeight;
            const maxW = window.innerWidth * 0.95;
            const maxH = window.innerHeight * 0.95;
            const newW = Math.min(w || 390, maxW);
            const newH = Math.min(h || 780, maxH);
            // 尺寸无变化则跳过，避免任何残留的来回抖动
            if (iframe.style.width === newW + 'px' && iframe.style.height === newH + 'px') return;
            iframe.style.width = newW + 'px';
            iframe.style.height = newH + 'px';

            // 内容变化时重新适配（仅挂一次）
            if (!iframe._fitObserver) {
                iframe._fitObserver = new ResizeObserver(() => this._fitToContent(iframe));
                iframe._fitObserver.observe(ref || doc.body);
            }
        } catch (e) {
            // 跨域或尚未就绪时静默跳过
        }
    }

    /**
     * 手机模式：切换「铺满页面 / 圆角手机壳」两种外框。
     * 只改 iframe 与容器的尺寸/圆角/投影，手机内部布局由 iframe 内的 body.phone-expanded 接管。
     * @param {boolean} fullscreen 是否铺满页面
     */
    setPhoneFullscreen(fullscreen) {
        if (!this.backdrop) return;
        const iframe = this.backdrop.querySelector('iframe');
        const container = iframe && iframe.parentElement;
        if (!iframe || !container) return;
        if (fullscreen) {
            Object.assign(iframe.style, {
                width: '100dvw',
                height: '100dvh',
                maxWidth: '100dvw',
                maxHeight: '100dvh',
            });
            Object.assign(container.style, {
                // .center 变体自带 width/height 90% + max 1400/900，必须显式放开，否则铺不满视口
                width: '100dvw',
                height: '100dvh',
                maxWidth: '100dvw',
                maxHeight: '100dvh',
                borderRadius: '0',
                boxShadow: 'none',
                background: 'transparent',
            });
        } else {
            Object.assign(iframe.style, {
                width: 'min(96vw, 440px)',
                height: 'min(94dvh, 900px)',
                maxWidth: '96vw',
                maxHeight: '94dvh',
            });
            Object.assign(container.style, {
                width: 'fit-content',
                height: 'fit-content',
                maxWidth: '',    // 交还 .center 变体的 1400/900 上限
                maxHeight: '',
                borderRadius: '61px',
                boxShadow: '0 30px 70px rgba(0, 0, 0, 0.5)',
                background: 'transparent',
            });
        }
    }

    /**
     * 直接替换 iframe 内容（用于同实例内重渲染，如保存设置后刷新手机视图）
     * @param {string} html srcdoc HTML 字符串
     */
    setSrcdoc(html) {
        if (!this.backdrop) return;
        const iframe = this.backdrop.querySelector('iframe');
        if (iframe) iframe.srcdoc = html;
    }
}
