/**
 * A simple, reusable dialog utility for use within the module editor iframe.
 */
export class IframeDialog {
    constructor(doc) {
        this.doc = doc; // The iframe's document
        this.dialogElement = null;
        this._isNativeDialog = false;
    }

    /**
     * Opens a dialog with the specified options.
     * @param {object} options
     * @param {string} options.title - The dialog title.
     * @param {string} options.content - The HTML content for the dialog body.
     * @param {Array<object>} options.buttons - Array of button configurations.
     *   - { text: string, className: string, onClick: (dialog) => void }
     * @param {() => void} [options.onClose] - 关闭时的回调（含 ✕ / 遮罩关闭）
     */
    open({ title, content, buttons, onClose }) {
        // Close any existing dialog
        this.close();
        this.onClose = typeof onClose === 'function' ? onClose : null;

        const hasOpenModalDialog = Boolean(this.doc?.querySelector('dialog[open]'));
        this._isNativeDialog = hasOpenModalDialog;

        if (hasOpenModalDialog) {
            const dlg = this.doc.createElement('dialog');
            dlg.className = 'iframe-dialog-native';
            dlg.innerHTML = `
                <div class="iframe-dialog-content">
                    <div class="iframe-dialog-header">
                        <h3 class="iframe-dialog-title">${title}</h3>
                        <button class="iframe-dialog-close">✕</button>
                    </div>
                    <div class="iframe-dialog-body">
                        ${content}
                    </div>
                    <div class="iframe-dialog-footer"></div>
                </div>
            `;
            this.dialogElement = dlg;
        } else {
            const dialogHTML = `
                <div class="iframe-dialog-overlay">
                    <div class="iframe-dialog-content">
                        <div class="iframe-dialog-header">
                            <h3 class="iframe-dialog-title">${title}</h3>
                            <button class="iframe-dialog-close">✕</button>
                        </div>
                        <div class="iframe-dialog-body">
                            ${content}
                        </div>
                        <div class="iframe-dialog-footer">
                            <!-- Buttons will be added here -->
                        </div>
                    </div>
                </div>
            `;
            const template = this.doc.createElement('template');
            template.innerHTML = dialogHTML;
            this.dialogElement = template.content.firstElementChild;
        }

        const footer = this.dialogElement.querySelector('.iframe-dialog-footer');
        if (buttons && buttons.length > 0) {
            buttons.forEach(btnConfig => {
                const button = this.doc.createElement('button');
                button.textContent = btnConfig.text;
                // Use the existing button classes from the editor
                button.className = `${btnConfig.className || 'btn-secondary'}`;
                button.style.padding = '6px 12px';
                button.style.fontSize = '13px';

                // 支持左对齐 (将按钮推到左边，利用 flex 布局)
                if (btnConfig.align === 'left') {
                    button.style.marginRight = 'auto';
                }

                button.addEventListener('click', () => {
                    if (btnConfig.onClick) {
                        btnConfig.onClick(this);
                    } else {
                        this.close();
                    }
                });
                footer.appendChild(button);
            });
        }

        this.dialogElement.querySelector('.iframe-dialog-close').addEventListener('click', () => this.close());
        // 遮罩关闭：仅当 mousedown 与 click 都落在 overlay 本身才关，
        // 避免从弹窗内拖选文字到遮罩释放被误判为点遮罩而关闭。
        let downOnOverlay = false;
        this.dialogElement.addEventListener('mousedown', (e) => {
            downOnOverlay = (e.target === this.dialogElement);
        });
        this.dialogElement.addEventListener('click', (e) => {
            if (downOnOverlay && e.target === this.dialogElement) {
                this.close();
            }
            downOnOverlay = false;
        });

        this.dialogElement.addEventListener('cancel', (e) => {
            if (!this._isNativeDialog) return;
            e.preventDefault();
            this.close();
        });

        this.doc.body.appendChild(this.dialogElement);

        if (this._isNativeDialog && typeof this.dialogElement.showModal === 'function') {
            this.dialogElement.showModal();
        } else {
            setTimeout(() => this.dialogElement?.classList.add('show'), 10);
        }
    }

    close() {
        const onClose = this.onClose;
        this.onClose = null;
        if (onClose) onClose();
        if (this.dialogElement) {
            const el = this.dialogElement;
            this.dialogElement = null;
            if (this._isNativeDialog) {
                this._isNativeDialog = false;
                try { if (el.open) el.close(); } catch { /* 忽略 */ }
                el.remove();
            } else {
                el.classList.remove('show');
                setTimeout(() => {
                    if (el.parentNode) {
                        el.parentNode.removeChild(el);
                    }
                }, 300);
            }
        }
    }
}

/**
 * 通用确认框（与编辑器删除确认同款：取消为重点色、确认动作为次要色）。
 * ✕ / 点遮罩关闭视为取消，Promise 必定 resolve，不会悬空。
 * @param {Document} doc
 * @param {{title?:string, message?:string, hint?:string, confirmText?:string, cancelText?:string}} [options]
 * @returns {Promise<boolean>}
 */
export function confirmWithDialog(doc, {
    title = '确认',
    message = '',
    hint = '',
    confirmText = '确定',
    cancelText = '取消',
} = {}) {
    return new Promise((resolve) => {
        const dlg = new IframeDialog(doc);
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        dlg.open({
            title,
            content: `<p>${message}</p>${hint ? `<p style="opacity:0.7">${hint}</p>` : ''}`,
            onClose: () => finish(false),
            buttons: [
                { text: cancelText, className: 'btn-primary', onClick: () => { finish(false); dlg.close(); } },
                { text: confirmText, className: 'btn-secondary', onClick: () => { finish(true); dlg.close(); } },
            ],
        });
    });
}