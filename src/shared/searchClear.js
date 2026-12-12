// src/shared/searchClear.js
// 搜索框清空按钮：输入框有内容时显示 ×，点击清空并派发 input 事件（复用调用方原有过滤逻辑）。
//
// 用法：
//   attachSearchClear(doc.getElementById('gen-search'));

import { translate } from '../../../../../i18n.js';

/**
 * 就地包装搜索输入框，追加一个「有内容才显示」的清空按钮。
 * 调用方原有的 input 监听不受影响：清空时派发 input 事件即可触发重新过滤。
 * @param {HTMLInputElement} inputEl 搜索输入框
 */
export function attachSearchClear(inputEl) {
    if (!inputEl || inputEl.dataset.ccSearchClear === '1') return;

    const ownerDoc = inputEl.ownerDocument;
    const wrap = ownerDoc.createElement('span');
    wrap.className = 'cc-search-wrap';

    inputEl.parentNode.insertBefore(wrap, inputEl);
    wrap.appendChild(inputEl);
    inputEl.classList.add('cc-search-input');
    inputEl.dataset.ccSearchClear = '1';

    const clearBtn = ownerDoc.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'cc-search-clear';
    clearBtn.title = translate('ccore_search_clear');
    clearBtn.textContent = '×';
    clearBtn.hidden = true;
    wrap.appendChild(clearBtn);

    const sync = () => { clearBtn.hidden = !inputEl.value; };
    inputEl.addEventListener('input', sync);

    clearBtn.addEventListener('click', () => {
        inputEl.value = '';
        sync();
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
        inputEl.focus();
    });
}
