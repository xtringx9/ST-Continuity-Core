// src/features/image-studio/ImageCharacterFieldManager.js
// 「字段管理」弹窗（基于原生 <dialog>.showModal()，零 backdrop-filter / 零自写 fixed 遮罩）
// 支持：自定义字段增删改排、when 三维度多选、key 合法性与唯一性校验、恢复默认 22 项。

import {
    FIELD_GROUPS,
    FIELD_GROUP_LABELS,
    DIM_OPTIONS,
    createFieldId,
    sanitizeFieldKey,
    normalizeFieldsList,
    mergeDefaultFieldsInto,
} from '../../services/image/imageCharacterModel.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

const DIM_LABELS = {
    view: { title: '视角', options: { front: '正面', side: '侧面', back: '背面' } },
    head: { title: '头部', options: { on: '入镜', off: '未入镜' } },
    upper: { title: '上身', options: { sfw: '日常', nsfw: '隐私', none: '未入镜' } },
    lower: { title: '下身', options: { sfw: '日常', nsfw: '隐私', none: '未入镜' } },
};

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function cloneFields(fields) {
    return (Array.isArray(fields) ? fields : []).map((f, idx) => ({
        id: String(f.id || ''),
        key: String(f.key || ''),
        label: String(f.label || ''),
        group: FIELD_GROUPS.includes(f.group) ? f.group : (f.group === 'detail' ? 'torso' : 'base'),
        role: f.role === 'negative' ? 'negative' : 'positive',
        default: f.default === 'off' ? 'off' : 'on',
        when: {
            view: Array.isArray(f.when?.view) ? [...f.when.view] : [],
            head: Array.isArray(f.when?.head) ? [...f.when.head] : [],
            upper: Array.isArray(f.when?.upper) ? [...f.when.upper] : [],
            lower: Array.isArray(f.when?.lower) ? [...f.when.lower] : [],
        },
        order: Number(f.order) || (idx + 1),
        llmHint: String(f.llmHint || ''),
    }));
}

/**
 * 打开「字段管理」原生 <dialog> 弹窗
 * @param {Document} doc
 * @param {Object} params
 * @param {Array<Object>} params.fields
 * @param {Array<Object>} [params.characters=[]]
 * @param {(nextFields: Array<Object>) => Promise<boolean>|boolean} params.onSave
 */
export function openFieldManagerDialog(doc, { fields = [], characters = [], onSave }) {
    if (!doc || !doc.body) return;

    // 避免重复打开
    doc.querySelector('dialog.np-field-dialog')?.remove();

    let draftFields = cloneFields(fields);
    const dialog = doc.createElement('dialog');
    dialog.className = 'np-field-dialog';

    dialog.innerHTML = `
        <div class="np-field-dialog-head">
            <div>
                <h3>自定义角色字段管理</h3>
                <div class="np-field-dialog-sub">每个字段通过稳定 <code>id</code> 关联角色数据；修改 <code>key</code> 或显示名不会丢失角色已填内容。<code>when</code> 某维度全不选即表示任意值皆匹配。</div>
            </div>
            <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
        </div>
        <div class="np-field-dialog-body" data-el="list"></div>
        <div class="np-field-dialog-foot">
            <div class="np-field-dialog-foot-left">
                <button type="button" class="btn-secondary" data-act="add">+ 新增字段</button>
                <button type="button" class="btn-secondary" data-act="reset-defaults" title="恢复或补回 22 个默认字段定义，并保留你的自定义字段">恢复默认22项</button>
            </div>
            <div class="np-field-dialog-foot-right">
                <button type="button" class="btn-secondary" data-act="cancel">取消</button>
                <button type="button" class="btn-primary" data-act="save">保存字段定义</button>
            </div>
        </div>
    `;

    const listEl = dialog.querySelector('[data-el="list"]');

    const countCharUsage = (fieldId) => {
        let cnt = 0;
        for (const ch of (Array.isArray(characters) ? characters : [])) {
            const val = String(ch?.fields?.[fieldId] ?? '').trim();
            if (val) cnt += 1;
        }
        return cnt;
    };

    const renderList = () => {
        listEl.innerHTML = '';
        if (draftFields.length === 0) {
            const empty = doc.createElement('div');
            empty.className = 'np-field-empty';
            empty.textContent = '暂无字段，请点击左下角「+ 新增字段」或「恢复默认22项」。';
            listEl.appendChild(empty);
            return;
        }

        draftFields.forEach((f, idx) => {
            const card = doc.createElement('div');
            card.className = 'np-field-row-card';
            const usageCount = countCharUsage(f.id);

            const groupOptions = FIELD_GROUPS.map(g => (
                `<option value="${g}"${f.group === g ? ' selected' : ''}>${escapeHtml(FIELD_GROUP_LABELS[g] || g)}</option>`
            )).join('');

            const whenHtml = ['view', 'head', 'upper', 'lower'].map((dim) => {
                const cfg = DIM_LABELS[dim];
                const selected = Array.isArray(f.when?.[dim]) ? f.when[dim] : [];
                const chips = DIM_OPTIONS[dim].map((val) => {
                    const active = selected.includes(val);
                    return `<button type="button" class="np-when-chip${active ? ' active' : ''}" data-dim="${dim}" data-val="${val}">${escapeHtml(cfg.options[val])}</button>`;
                }).join('');
                return `
                    <div class="np-when-group">
                        <span class="np-when-title">${cfg.title}</span>
                        <div class="np-when-chips">${chips}</div>
                    </div>
                `;
            }).join('');

            card.innerHTML = `
                <div class="np-field-row-head">
                    <span class="np-field-idx">#${idx + 1}</span>
                    <span class="np-field-id-tag" title="内部稳定 ID（创建后不变）">id: ${escapeHtml(f.id)}</span>
                    ${usageCount > 0 ? `<span class="np-field-usage">${usageCount} 个角色已填</span>` : ''}
                    <div class="np-field-row-actions">
                        <button type="button" class="btn-secondary" data-row-act="up" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
                        <button type="button" class="btn-secondary" data-row-act="down" ${idx === draftFields.length - 1 ? 'disabled' : ''} title="下移">↓</button>
                        <button type="button" class="btn-secondary np-field-del-btn" data-row-act="delete" ${draftFields.length <= 1 ? 'disabled' : ''} title="删除字段">删除</button>
                    </div>
                </div>
                <div class="np-field-row-grid">
                    <div class="form-group form-stacked">
                        <label>代号 key（英文/数字/下划线）</label>
                        <input type="text" data-field="key" value="${escapeHtml(f.key)}" placeholder="如 eyewear" />
                    </div>
                    <div class="form-group form-stacked">
                        <label>中文显示名</label>
                        <input type="text" data-field="label" value="${escapeHtml(f.label)}" placeholder="如 眼镜/眼饰" />
                    </div>
                    <div class="form-group form-stacked">
                        <label>分组</label>
                        <select data-field="group">${groupOptions}</select>
                    </div>
                    <div class="form-group form-stacked">
                        <label>拼入方向</label>
                        <select data-field="role">
                            <option value="positive"${f.role !== 'negative' ? ' selected' : ''}>正向提示词 (positive)</option>
                            <option value="negative"${f.role === 'negative' ? ' selected' : ''}>角色负面 (negative)</option>
                        </select>
                    </div>
                    <div class="form-group form-stacked">
                        <label>命中条件时默认</label>
                        <select data-field="default">
                            <option value="on"${f.default !== 'off' ? ' selected' : ''}>默认启用 (on)</option>
                            <option value="off"${f.default === 'off' ? ' selected' : ''}>默认关闭 (off · 需显式 add)</option>
                        </select>
                    </div>
                    <div class="form-group form-stacked">
                        <label>说明备注 (llmHint)</label>
                        <input type="text" data-field="llmHint" value="${escapeHtml(f.llmHint)}" placeholder="可选：给用户看的字段说明" />
                    </div>
                </div>
                <div class="np-field-when-row">
                    <span class="np-field-when-label">when 匹配条件（留空=任意）：</span>
                    ${whenHtml}
                </div>
            `;

            card.querySelector('[data-field="key"]').addEventListener('input', (e) => {
                f.key = e.target.value;
            });
            card.querySelector('[data-field="label"]').addEventListener('input', (e) => {
                f.label = e.target.value;
            });
            card.querySelector('[data-field="group"]').addEventListener('change', (e) => {
                f.group = e.target.value;
            });
            card.querySelector('[data-field="role"]').addEventListener('change', (e) => {
                f.role = e.target.value;
            });
            card.querySelector('[data-field="default"]').addEventListener('change', (e) => {
                f.default = e.target.value;
            });
            card.querySelector('[data-field="llmHint"]').addEventListener('input', (e) => {
                f.llmHint = e.target.value;
            });

            card.querySelectorAll('.np-when-chip').forEach((chip) => {
                chip.addEventListener('click', () => {
                    const dim = chip.getAttribute('data-dim');
                    const val = chip.getAttribute('data-val');
                    f.when ||= { view: [], head: [], upper: [], lower: [] };
                    const arr = Array.isArray(f.when[dim]) ? f.when[dim] : [];
                    const pos = arr.indexOf(val);
                    if (pos >= 0) arr.splice(pos, 1);
                    else arr.push(val);
                    f.when[dim] = arr;
                    chip.classList.toggle('active', pos < 0);
                });
            });

            card.querySelector('[data-row-act="up"]').addEventListener('click', () => {
                if (idx <= 0) return;
                const tmp = draftFields[idx - 1];
                draftFields[idx - 1] = draftFields[idx];
                draftFields[idx] = tmp;
                renderList();
            });
            card.querySelector('[data-row-act="down"]').addEventListener('click', () => {
                if (idx >= draftFields.length - 1) return;
                const tmp = draftFields[idx + 1];
                draftFields[idx + 1] = draftFields[idx];
                draftFields[idx] = tmp;
                renderList();
            });
            card.querySelector('[data-row-act="delete"]').addEventListener('click', async () => {
                if (draftFields.length <= 1) return;
                if (usageCount > 0) {
                    const ok = await confirmWithDialog(doc, {
                        title: '删除字段确认',
                        message: `字段「${f.label || f.key}」当前有 ${usageCount} 个角色已填写内容，确定删除该字段定义吗？`,
                        hint: '角色 JSON 中原字段值不会被立即清除，但界面与展开装配将不再使用它。',
                        confirmText: '删除字段',
                    });
                    if (!ok) return;
                }
                draftFields.splice(idx, 1);
                renderList();
            });

            listEl.appendChild(card);
        });
    };

    const closeDialog = () => {
        try {
            if (dialog.open) dialog.close();
        } catch { /* 忽略 */ }
        dialog.remove();
    };

    dialog.querySelector('[data-act="close"]').addEventListener('click', closeDialog);
    dialog.querySelector('[data-act="cancel"]').addEventListener('click', closeDialog);

    dialog.addEventListener('click', (e) => {
        if (e.target === dialog) {
            closeDialog();
        }
    });

    dialog.querySelector('[data-act="add"]').addEventListener('click', () => {
        const nextIdx = draftFields.length + 1;
        const baseKey = sanitizeFieldKey(`custom_${nextIdx}`);
        const existingKeys = new Set(draftFields.map(f => String(f.key || '').trim().toLowerCase()));
        let key = baseKey;
        let suffix = 2;
        while (existingKeys.has(key)) {
            key = `${baseKey}_${suffix++}`;
        }
        const newId = createFieldId(key);
        const idExists = draftFields.some(f => f.id === newId);
        draftFields.push({
            id: idExists ? createFieldId() : newId,
            key,
            label: `自定义字段 ${nextIdx}`,
            group: 'accessory',
            role: 'positive',
            default: 'on',
            when: { view: [], head: [], upper: [], lower: [] },
            order: draftFields.length + 1,
            llmHint: '',
        });
        renderList();
        listEl.scrollTop = listEl.scrollHeight;
    });

    dialog.querySelector('[data-act="reset-defaults"]').addEventListener('click', async () => {
        const ok = await confirmWithDialog(doc, {
            title: '恢复默认 22 项字段',
            message: '确定将 22 个内置字段恢复为默认配置与排序吗？',
            hint: '你额外新增的自定义字段以及角色已填的字段值都会保留。',
            confirmText: '恢复默认',
        });
        if (!ok) return;
        draftFields = cloneFields(mergeDefaultFieldsInto(draftFields));
        renderList();
        showToast(doc, '已恢复默认 22 项字段草稿，点击「保存字段定义」生效', 'info');
    });

    dialog.querySelector('[data-act="save"]').addEventListener('click', async () => {
        const seenKeys = new Set();
        for (let i = 0; i < draftFields.length; i++) {
            const f = draftFields[i];
            const cleanKey = String(f.key || '').trim();
            const cleanLabel = String(f.label || '').trim();
            if (!cleanKey) {
                showToast(doc, `第 ${i + 1} 项的代号 key 不能为空`, 'error');
                return;
            }
            if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(cleanKey)) {
                showToast(doc, `第 ${i + 1} 项代号「${cleanKey}」仅支持英文字母开头，包含字母/数字/下划线`, 'error');
                return;
            }
            const lowerKey = cleanKey.toLowerCase();
            if (seenKeys.has(lowerKey)) {
                showToast(doc, `字段代号「${cleanKey}」重复，请确保每项唯一`, 'error');
                return;
            }
            seenKeys.add(lowerKey);
            if (!cleanLabel) {
                showToast(doc, `第 ${i + 1} 项「${cleanKey}」的中文显示名不能为空`, 'error');
                return;
            }
            f.key = cleanKey;
            f.label = cleanLabel;
            f.order = i + 1;
        }

        const normalized = normalizeFieldsList(draftFields);
        const ok = await onSave?.(normalized);
        if (ok !== false) {
            closeDialog();
        }
    });

    renderList();
    doc.body.appendChild(dialog);
    dialog.showModal();
}
