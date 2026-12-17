// src/shared/textareaExpander.js
// 多行文本框「展开编辑」角标：就地包装 iframe 内的任意 textarea，在框内右下角补一个 ⤢，
// 点开弹出 IframeDialog 大号编辑框，确定后写回原 textarea 并派发 input 事件
// （复用调用方原有的 change / 脏标记逻辑，不改任何 textarea 标记与保存函数）。
//
// 用法：
//   initTextareaExpander(iframeDocument);

import { translate } from '../../../../../i18n.js';
import { IframeDialog } from './IframeDialog.js';

// 子树重渲染（详情页切换 / 变量列表重建 / tab 切换）后的补角标防抖间隔
const SCAN_DELAY = 150;

/**
 * 不该加角标的文本框：单行、只读、已在弹窗内、已处理过。
 * @param {HTMLTextAreaElement} ta
 */
function shouldSkip(ta) {
    if (ta.dataset.ccTaExpand === '1') return true;
    if (ta.hasAttribute('data-cc-ta-skip')) return true;
    if (ta.readOnly || ta.disabled) return true;
    // 显式要求可展开的弹窗内文本框不受「弹窗/单行跳过」限制
    if (!ta.hasAttribute('data-cc-ta-force')) {
        // 弹窗里本身已经是大号编辑框，不再套一层
        if (ta.closest('.iframe-dialog-overlay')) return true;
        // rows="1" 的导入框 / 搜索框按单行输入处理
        if (parseInt(ta.getAttribute('rows') || '0', 10) === 1) return true;
    }
    return false;
}

/**
 * 就地包装：<span class="cc-ta-wrap"><textarea></textarea><button>⤢</button></span>
 * 包装器是 span（display:block），避免命中 `.form-group > div` 等既有布局规则。
 * @param {HTMLTextAreaElement} ta
 */
function wrapTextarea(ta) {
    const doc = ta.ownerDocument;
    ta.dataset.ccTaExpand = '1';

    const wrap = doc.createElement('span');
    wrap.className = 'cc-ta-wrap';
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(ta);

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'cc-ta-expand';
    btn.title = translate('ccore_ta_expand');
    btn.textContent = '⤢';
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openExpandDialog(ta);
    });
    wrap.appendChild(btn);
}

/**
 * 弹窗内大号编辑：确定时写回原 textarea。
 * @param {HTMLTextAreaElement} ta
 */
function openExpandDialog(ta) {
    const doc = ta.ownerDocument;
    const dlg = new IframeDialog(doc);

    // 尽量用关联的 label 文本作标题，让用户知道自己在编辑哪个字段
    const labelText = ta.closest('.form-group')?.querySelector('label')?.textContent?.trim();

    dlg.open({
        title: labelText || translate('ccore_ta_expand'),
        content: `<textarea class="cc-ta-expand-area" spellcheck="false"></textarea>`,
        buttons: [
            {
                text: translate('ccore_btn_cancel'),
                className: 'btn-secondary',
                onClick: () => dlg.close(),
            },
            {
                text: translate('ccore_btn_confirm'),
                className: 'btn-primary',
                onClick: () => {
                    const area = dlg.dialogElement?.querySelector('.cc-ta-expand-area');
                    if (area && ta.value !== area.value) {
                        ta.value = area.value;
                        ta.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    dlg.close();
                    ta.focus();
                },
            },
        ],
    });

    const area = dlg.dialogElement.querySelector('.cc-ta-expand-area');
    if (ta.placeholder) area.placeholder = ta.placeholder;
    area.value = ta.value;

    // 弹窗壳默认 520px 宽，长文本需要更宽的编辑面
    const shell = dlg.dialogElement.querySelector('.iframe-dialog-content');
    if (shell) shell.style.width = 'min(94%, 900px)';

    area.focus();
    area.selectionStart = area.selectionEnd = area.value.length;
}

/**
 * 初始化：扫描 doc 内所有 textarea 补角标，并监听后续重渲染增量补回。
 * @param {Document} doc iframe 的 document
 */
export function initTextareaExpander(doc) {
    if (!doc || doc.__ccTaExpanderReady) return;
    doc.__ccTaExpanderReady = true;

    const scan = () => {
        doc.querySelectorAll('textarea').forEach((ta) => {
            if (!shouldSkip(ta)) wrapTextarea(ta);
        });
    };

    scan();

    // 包装与重渲染都会触发子树变化；已处理的框带 dataset 标记，重复 scan 不再改动，
    // 因此观察器会自然收敛，不会自激循环。
    const view = doc.defaultView;
    let timer = null;
    const observer = new view.MutationObserver(() => {
        if (timer) return;
        timer = view.setTimeout(() => {
            timer = null;
            scan();
        }, SCAN_DELAY);
    });
    observer.observe(doc.body, { childList: true, subtree: true });
}
