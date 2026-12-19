// src/features/module-editor/PostActionManagerDialog.js
// 可复用提示词后置动作脚本管理弹窗（原生 <dialog>.showModal()，零 backdrop-filter）。
// 独立读写 user/files/ccore_post_actions_store.json；导入脚本强制默认未信任。

import {
    ready as storeReady,
    getPostActionStoreError,
    getPostActions,
    upsertPostAction,
    deletePostAction,
    setPostActionTrusted,
    importPostActionsSafe,
    savePostActionStoreNow,
} from '../../singleton/postActionStore.js';
import {
    createPostActionId,
    isPostActionScriptTrusted,
    computeActionCodeHash,
} from '../../services/postActionCore.js';
import { confirmWithDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const SAMPLE_SCRIPT_CODE = `// 可用上下文 ctx：
//   ctx.text        — LLM 原始返回文本
//   ctx.mesId       — 当前楼层号
//   ctx.outerSwipeId — 当前正文 swipe
//   ctx.saveGenerator(name, content, { mode: 'append'|'overwrite' })
//   ctx.writeModuleData(content, { mode: 'append'|'overwrite' })
//   ctx.mergeImagePlan(text, { writeMode: 'append'|'replace_by_id' })
//   ctx.parseImagePlan(text)
//   ctx.copyText(text)
//   ctx.toast(msg, 'success'|'info'|'warning'|'error')
//   ctx.confirm(msg)

await ctx.copyText(ctx.text);
ctx.toast(\`已复制楼层 #\${ctx.mesId} 的返回结果（\${ctx.text.length} 字）\`, 'success');
return '已复制返回结果';`;

/**
 * 打开独立后置动作脚本管理弹窗
 * @param {Document} doc
 * @param {{ onChanged?: () => void }} [options]
 */
export async function openPostActionManagerDialog(doc, { onChanged } = {}) {
    if (!doc?.body) return;
    await storeReady().catch(() => {});

    doc.querySelector('dialog.ccore-pa-mgr-dialog')?.remove();

    let selectedId = getPostActions()[0]?.id || '';
    const dlg = doc.createElement('dialog');
    dlg.className = 'ccore-pa-mgr-dialog';
    dlg.style.cssText = 'width:min(820px,94vw);max-height:86vh;padding:0;border-radius:8px;border:1px solid var(--border-color,rgba(128,128,128,0.3));background:var(--bg-primary,#fff);color:var(--text-primary,#111827);overflow:hidden;';

    const storeErr = getPostActionStoreError();

    dlg.innerHTML = `
        <div style="display:flex;flex-direction:column;height:min(640px,86vh);">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid var(--border-color,rgba(128,128,128,0.22));gap:8px;">
                <div>
                    <strong style="font-size:14px;">后置动作脚本管理</strong>
                    <span style="font-size:11px;opacity:0.7;margin-left:8px;">独立存储于 ccore_post_actions_store.json</span>
                </div>
                <div style="display:flex;gap:6px;align-items:center;">
                    <input type="file" accept=".json,application/json" data-el="import-file" style="display:none;" />
                    <button type="button" class="btn-secondary" data-act="import" style="font-size:12px;padding:3px 8px;">导入</button>
                    <button type="button" class="btn-secondary" data-act="export" style="font-size:12px;padding:3px 8px;">导出</button>
                    <button type="button" class="header-close-btn" data-act="close" title="关闭">✕</button>
                </div>
            </div>
            ${storeErr ? `<div style="padding:8px 14px;background:rgba(220,38,38,0.12);color:#dc2626;font-size:12px;">读取失败，当前处于防误覆盖保护态：${escapeHtml(storeErr.message || storeErr)}</div>` : ''}
            <div style="display:grid;grid-template-columns:220px 1fr;flex:1 1 auto;min-height:0;">
                <aside style="border-right:1px solid var(--border-color,rgba(128,128,128,0.22));display:flex;flex-direction:column;min-height:0;">
                    <div style="padding:8px;border-bottom:1px solid var(--border-color,rgba(128,128,128,0.15));">
                        <button type="button" class="btn-primary" data-act="new" style="width:100%;font-size:12px;padding:4px 8px;">+ 新建脚本</button>
                    </div>
                    <div data-el="list" style="flex:1 1 auto;overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:4px;"></div>
                </aside>
                <div data-el="editor" style="padding:12px 14px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;min-height:0;"></div>
            </div>
        </div>
    `;

    const listEl = dlg.querySelector('[data-el="list"]');
    const editorEl = dlg.querySelector('[data-el="editor"]');
    const importInput = dlg.querySelector('[data-el="import-file"]');

    const notifyChange = () => onChanged?.();

    const renderList = () => {
        const actions = getPostActions();
        if (!listEl) return;
        if (actions.length === 0) {
            listEl.innerHTML = '<div style="padding:10px;font-size:12px;opacity:0.65;text-align:center;">暂无脚本，点击上方新建。</div>';
            return;
        }
        listEl.innerHTML = actions.map(a => {
            const active = a.id === selectedId;
            const trusted = isPostActionScriptTrusted(a);
            return `
                <button type="button" data-pa-id="${escapeHtml(a.id)}" style="text-align:left;padding:6px 8px;border-radius:6px;border:1px solid ${active ? 'var(--accent-color,#2563eb)' : 'transparent'};background:${active ? 'rgba(37,99,235,0.1)' : 'transparent'};color:inherit;cursor:pointer;display:flex;flex-direction:column;gap:2px;">
                    <span style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(a.name)}</span>
                    <span style="font-size:10px;color:${trusted ? '#16a34a' : '#d97706'};">${trusted ? '● 已信任' : '○ 未信任（禁止执行）'}</span>
                </button>
            `;
        }).join('');
        listEl.querySelectorAll('[data-pa-id]').forEach(btn => {
            btn.addEventListener('click', () => {
                selectedId = btn.getAttribute('data-pa-id') || '';
                renderList();
                renderEditor();
            });
        });
    };

    const renderEditor = () => {
        if (!editorEl) return;
        const actions = getPostActions();
        const cur = actions.find(a => a.id === selectedId) || null;
        if (!cur) {
            editorEl.innerHTML = '<div style="margin:auto;font-size:12px;opacity:0.65;">请选择或新建一个可复用后置动作脚本。</div>';
            return;
        }
        const trusted = isPostActionScriptTrusted(cur);
        const curHash = computeActionCodeHash(cur.code);

        editorEl.innerHTML = `
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <div class="form-group form-stacked" style="flex:1 1 200px;">
                    <label>脚本名称</label>
                    <input type="text" data-f="name" value="${escapeHtml(cur.name)}" />
                </div>
                <div class="form-group form-stacked" style="flex:1 1 180px;">
                    <label>说明（可选）</label>
                    <input type="text" data-f="desc" value="${escapeHtml(cur.description || '')}" placeholder="用途备注" />
                </div>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--border-color,rgba(128,128,128,0.22));border-radius:6px;">
                <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                    <input type="checkbox" data-f="trusted"${trusted ? ' checked' : ''} />
                    <span>信任并允许执行当前代码（修改代码后需重新确认）</span>
                </label>
                <span style="font-size:10px;opacity:0.7;font-family:monospace;">${escapeHtml(curHash)}</span>
            </div>
            <details style="font-size:11px;opacity:0.85;">
                <summary style="cursor:pointer;">查看可用 ctx API 速查</summary>
                <pre style="margin:4px 0 0;padding:6px 8px;border-radius:4px;background:rgba(128,128,128,0.08);white-space:pre-wrap;">ctx.text / ctx.mesId / ctx.outerSwipeId / ctx.generatorName / ctx.prompt
ctx.saveGenerator(name, content, { mode: 'append'|'overwrite' })
ctx.writeModuleData(content, { mode: 'append'|'overwrite' })
ctx.mergeImagePlan(text, { writeMode: 'append'|'replace_by_id' })
ctx.parseImagePlan(text) / ctx.copyText(text) / ctx.toast(msg, kind) / ctx.confirm(msg)</pre>
            </details>
            <textarea data-f="code" style="flex:1 1 220px;min-height:220px;font-family:ui-monospace,Consolas,monospace;font-size:12px;padding:8px;border-radius:6px;border:1px solid var(--border-color,rgba(128,128,128,0.3));background:var(--bg-input,#fff);color:var(--text-input,#111827);resize:vertical;">${escapeHtml(cur.code || '')}</textarea>
            <div style="display:flex;justify-content:space-between;gap:8px;">
                <button type="button" class="btn-secondary" data-act="delete" style="color:#dc2626;">删除脚本</button>
                <button type="button" class="btn-primary" data-act="save">保存脚本</button>
            </div>
        `;

        editorEl.querySelector('[data-act="save"]')?.addEventListener('click', async () => {
            try {
                const name = String(editorEl.querySelector('[data-f="name"]')?.value || '').trim() || '未命名脚本';
                const description = String(editorEl.querySelector('[data-f="desc"]')?.value || '').trim();
                const code = String(editorEl.querySelector('[data-f="code"]')?.value || '');
                const wantTrust = Boolean(editorEl.querySelector('[data-f="trusted"]')?.checked);
                const hash = computeActionCodeHash(code);
                upsertPostAction({
                    id: cur.id,
                    name,
                    description,
                    code,
                    trusted: wantTrust && code.trim().length > 0,
                    trustedHash: wantTrust ? hash : '',
                });
                await savePostActionStoreNow();
                showToast(doc, `已保存脚本「${name}」`, 'success');
                renderList();
                renderEditor();
                notifyChange();
            } catch (err) {
                showToast(doc, `保存失败：${err?.message || err}`, 'error');
            }
        });

        editorEl.querySelector('[data-f="trusted"]')?.addEventListener('change', async (e) => {
            try {
                const codeChanged = String(editorEl.querySelector('[data-f="code"]')?.value || '') !== String(cur.code || '');
                if (codeChanged) {
                    showToast(doc, '代码有未保存修改，请点击「保存脚本」同步信任哈希', 'info');
                    return;
                }
                setPostActionTrusted(cur.id, Boolean(e.target.checked));
                await savePostActionStoreNow();
                renderList();
                renderEditor();
                notifyChange();
            } catch (err) {
                showToast(doc, `更新信任态失败：${err?.message || err}`, 'error');
            }
        });

        editorEl.querySelector('[data-act="delete"]')?.addEventListener('click', async () => {
            const ok = await confirmWithDialog(doc, {
                title: '删除脚本',
                message: `确定删除后置动作脚本「${cur.name}」吗？引用它的提示词将回退为拦截提示。`,
                confirmText: '删除',
                cancelText: '取消',
            });
            if (!ok) return;
            try {
                deletePostAction(cur.id);
                await savePostActionStoreNow();
                selectedId = getPostActions()[0]?.id || '';
                renderList();
                renderEditor();
                notifyChange();
            } catch (err) {
                showToast(doc, `删除失败：${err?.message || err}`, 'error');
            }
        });
    };

    dlg.querySelector('[data-act="new"]')?.addEventListener('click', async () => {
        try {
            const created = upsertPostAction({
                id: createPostActionId(),
                name: `自定义动作 ${getPostActions().length + 1}`,
                description: '',
                code: SAMPLE_SCRIPT_CODE,
                trusted: false,
                trustedHash: '',
            });
            await savePostActionStoreNow();
            selectedId = created.id;
            renderList();
            renderEditor();
            notifyChange();
        } catch (err) {
            showToast(doc, `新建失败：${err?.message || err}`, 'error');
        }
    });

    dlg.querySelector('[data-act="export"]')?.addEventListener('click', () => {
        const payload = JSON.stringify({
            type: 'ccore-post-actions',
            version: 1,
            actions: getPostActions().map(a => ({ id: a.id, name: a.name, description: a.description, code: a.code })),
        }, null, 2);
        const blob = new Blob([payload], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = `ccore_post_actions_${new Date().toISOString().slice(0, 10)}.json`;
        doc.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    });

    dlg.querySelector('[data-act="import"]')?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', async () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (!file) return;
        try {
            const parsed = JSON.parse(await file.text());
            const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.actions) ? parsed.actions : []);
            const imported = importPostActionsSafe(list);
            await savePostActionStoreNow();
            if (imported[0]?.id) selectedId = imported[0].id;
            showToast(doc, `已导入 ${imported.length} 条脚本（出于安全默认设为未信任，请审查后勾选）`, 'warning');
            renderList();
            renderEditor();
            notifyChange();
        } catch (err) {
            showToast(doc, `导入失败：${err?.message || err}`, 'error');
        }
    });

    const close = () => {
        try { if (dlg.open) dlg.close(); } catch { /* 忽略 */ }
        dlg.remove();
    };
    dlg.querySelector('[data-act="close"]')?.addEventListener('click', close);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });

    renderList();
    renderEditor();
    doc.body.appendChild(dlg);
    dlg.showModal();
}
