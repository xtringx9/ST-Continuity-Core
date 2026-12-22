// src/features/module-editor/PluginBackupDialog.js
// 全插件配置导出/导入弹窗（默认剥离隐私字段，导入含实时差异预览与合并/覆盖选项）。

import { IframeDialog } from '../../shared/IframeDialog.js';
import { showToast } from '../../shared/Toast.js';
import { errorLog } from '../../utils/logger.js';
import {
    PLUGIN_BACKUP_SECTION_DEFS,
    sanitizePluginBackupSnapshot,
    summarizeSectionCount,
    validatePluginBackupEnvelope,
    computePluginBackupDiffSummary,
} from '../../services/pluginBackupCore.js';
import {
    collectCurrentPluginSections,
    downloadPluginBackup,
    applyPluginBackupImport,
} from '../../services/pluginBackupService.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderSectionCheckboxRows(defs, sectionsMap, { prefix, disabledMissing = false } = {}) {
    const groups = [
        { key: 'config', title: '插件设置与功能配置' },
        { key: 'library', title: '独立资产库' },
    ];
    return groups.map(({ key, title }) => {
        const rows = defs.filter(d => d.category === key).map((d) => {
            const exists = sectionsMap[d.id] !== undefined;
            const summary = exists ? summarizeSectionCount(d.id, sectionsMap[d.id]) : '不可用';
            const disabled = disabledMissing && !exists;
            return `
                <label style="display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:4px;border:1px solid var(--border-color);font-size:12px;cursor:${disabled ? 'not-allowed' : 'pointer'};opacity:${disabled ? '0.5' : '1'};">
                    <input type="checkbox" data-${prefix}-sec="${escapeHtml(d.id)}" data-${prefix}-cat="${key}" ${disabled ? 'disabled' : 'checked'} style="margin:0;width:auto;" />
                    <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(d.label)}</span>
                    <span style="opacity:0.65;font-size:11px;white-space:nowrap;">${escapeHtml(summary)}</span>
                </label>
            `;
        }).join('');
        return `
            <div style="margin-top:8px;">
                <div style="font-size:11px;font-weight:600;opacity:0.75;margin-bottom:4px;">${title}</div>
                <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:5px;">${rows}</div>
            </div>
        `;
    }).join('');
}

/**
 * 打开整插件配置导出弹窗
 * @param {Document} doc
 */
export async function openPluginBackupExportDialog(doc) {
    if (!doc?.body) return;
    const { sections, storeErrors } = await collectCurrentPluginSections();
    const dialog = new IframeDialog(doc);

    const errBanner = storeErrors.length > 0
        ? `<div style="margin-bottom:8px;padding:6px 10px;border-radius:6px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.1);color:var(--text-error,#ef4444);font-size:11px;">以下资产库读取失败，本次将跳过：${escapeHtml(storeErrors.map(e => e.id).join('、'))}</div>`
        : '';

    const content = `
        <div style="width:min(680px,86vw);max-width:100%;font-size:12px;">
            ${errBanner}
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                <span style="opacity:0.75;">快速选择：</span>
                <button type="button" class="btn-secondary" data-exp-quick="all" style="padding:2px 8px;font-size:11px;">全选</button>
                <button type="button" class="btn-secondary" data-exp-quick="config" style="padding:2px 8px;font-size:11px;">仅配置</button>
                <button type="button" class="btn-secondary" data-exp-quick="library" style="padding:2px 8px;font-size:11px;">仅资产库</button>
                <button type="button" class="btn-secondary" data-exp-quick="none" style="padding:2px 8px;font-size:11px;">清空</button>
            </div>
            <div style="max-height:46vh;overflow-y:auto;padding-right:2px;">
                ${renderSectionCheckboxRows(PLUGIN_BACKUP_SECTION_DEFS, sections, { prefix: 'exp', disabledMissing: true })}
            </div>
            <div style="margin-top:12px;padding:8px 10px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-card);">
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
                    <input type="checkbox" id="cc-pbk-include-secrets" style="margin:0;width:auto;" />
                    <span>包含 API 密钥、端点地址与连接配置等隐私信息（仅限本人备份，勿分享）</span>
                </label>
                <div id="cc-pbk-secret-hint" style="margin-top:5px;font-size:11px;line-height:1.4;opacity:0.85;"></div>
            </div>
        </div>
    `;

    dialog.open({
        title: '导出整插件配置',
        content,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: '导出 JSON',
                className: 'btn-primary',
                onClick: async (d) => {
                    const root = d.dialog || doc;
                    const selected = Array.from(root.querySelectorAll('[data-exp-sec]:checked'))
                        .map(el => el.getAttribute('data-exp-sec'))
                        .filter(Boolean);
                    if (selected.length === 0) {
                        showToast(doc, '请至少选择一个要导出的分区', 'warning');
                        return;
                    }
                    const includeSecrets = Boolean(root.querySelector('#cc-pbk-include-secrets')?.checked);
                    try {
                        const { fileName, envelope } = await downloadPluginBackup(doc, {
                            selectedSectionIds: selected,
                            includeSecrets,
                        });
                        const secTip = includeSecrets
                            ? '（已包含隐私信息，请妥善保管）'
                            : `（已自动剥离 ${envelope.strippedSecretCount} 项隐私字段）`;
                        showToast(doc, `已导出 ${fileName} ${secTip}`, 'success');
                        d.close();
                    } catch (err) {
                        errorLog('[PluginBackup] 导出失败:', err);
                        showToast(doc, `导出失败：${err?.message || err}`, 'error');
                    }
                },
            },
        ],
    });

    const root = dialog.dialog || doc;
    const secretCb = root.querySelector('#cc-pbk-include-secrets');
    const secretHint = root.querySelector('#cc-pbk-secret-hint');

    const updateSecretHint = () => {
        if (!secretHint) return;
        const selected = Array.from(root.querySelectorAll('[data-exp-sec]:checked'))
            .map(el => el.getAttribute('data-exp-sec'))
            .filter(Boolean);
        if (secretCb?.checked) {
            secretHint.style.color = 'var(--text-warning, #f59e0b)';
            secretHint.textContent = '⚠ 警告：导出文件将包含你的 API 密钥、私有端点与连接管理配置，请仅用于个人备份，切勿发给他人。';
        } else {
            const picked = {};
            for (const id of selected) {
                if (sections[id] !== undefined) picked[id] = sections[id];
            }
            const { strippedCount } = sanitizePluginBackupSnapshot(picked, { includeSecrets: false });
            secretHint.style.color = 'var(--text-secondary, inherit)';
            secretHint.textContent = `默认安全导出：将自动剥离 ${strippedCount} 项隐私字段（API Key / Token / 私有端点 / 连接 profiles）。`;
        }
    };

    root.querySelectorAll('[data-exp-quick]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const action = btn.getAttribute('data-exp-quick');
            root.querySelectorAll('[data-exp-sec]').forEach((cb) => {
                if (cb.disabled) return;
                const cat = cb.getAttribute('data-exp-cat');
                if (action === 'all') cb.checked = true;
                else if (action === 'none') cb.checked = false;
                else cb.checked = cat === action;
            });
            updateSecretHint();
        });
    });

    root.querySelectorAll('[data-exp-sec]').forEach(cb => cb.addEventListener('change', updateSecretHint));
    secretCb?.addEventListener('change', updateSecretHint);
    updateSecretHint();
}

/**
 * 打开整插件配置导入弹窗（选择 JSON → 差异预览 → 确认导入）
 * @param {Document} doc
 * @param {{ onApplied?: (res: { applied: string[], failed: Array<{ id: string, error: string }> }) => void }} [options]
 */
export function openPluginBackupImportDialog(doc, { onApplied } = {}) {
    if (!doc?.body) return;
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.style.display = 'none';
    doc.body.appendChild(input);

    input.onchange = async (e) => {
        const file = e.target.files?.[0];
        input.remove();
        if (!file) return;
        try {
            const text = await file.text();
            let parsed;
            try {
                parsed = JSON.parse(text);
            } catch {
                showToast(doc, '备份文件不是合法的 JSON 格式', 'error');
                return;
            }
            const validation = validatePluginBackupEnvelope(parsed);
            if (!validation.valid) {
                showToast(doc, validation.error, 'error');
                return;
            }
            await showImportPreviewDialog(doc, validation.envelope, validation.presentSectionIds, { onApplied });
        } catch (err) {
            errorLog('[PluginBackup] 读取备份文件失败:', err);
            showToast(doc, `读取备份失败：${err?.message || err}`, 'error');
        }
    };

    input.click();
}

async function showImportPreviewDialog(doc, envelope, presentSectionIds, { onApplied } = {}) {
    const { sections: currentSections, storeErrors } = await collectCurrentPluginSections();
    const presentDefs = PLUGIN_BACKUP_SECTION_DEFS.filter(d => presentSectionIds.includes(d.id));
    const dialog = new IframeDialog(doc);

    const metaParts = [];
    if (envelope.exportedAt) metaParts.push(`导出时间：${envelope.exportedAt.replace('T', ' ').slice(0, 19)}`);
    if (envelope.pluginVersion) metaParts.push(`插件版本：${envelope.pluginVersion}`);
    metaParts.push(envelope.includeSecrets ? '含隐私字段' : '已脱敏备份');

    const errBanner = storeErrors.length > 0
        ? `<div style="margin-bottom:8px;padding:6px 10px;border-radius:6px;border:1px solid rgba(239,68,68,0.4);background:rgba(239,68,68,0.1);color:var(--text-error,#ef4444);font-size:11px;">以下资产库当前读取失败，导入可能受影响：${escapeHtml(storeErrors.map(e => e.id).join('、'))}</div>`
        : '';

    const content = `
        <div style="width:min(720px,88vw);max-width:100%;font-size:12px;">
            <div style="padding:7px 10px;margin-bottom:8px;border-radius:6px;border:1px solid var(--border-color);background:var(--bg-card);font-size:11px;opacity:0.9;">
                ${escapeHtml(metaParts.join(' · '))}
            </div>
            ${errBanner}
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-bottom:8px;">
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                    <input type="radio" name="cc-pbk-mode" value="merge" checked style="margin:0;width:auto;" />
                    <span>合并导入（推荐，保留本机已有条目）</span>
                </label>
                <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
                    <input type="radio" name="cc-pbk-mode" value="overwrite" style="margin:0;width:auto;" />
                    <span>覆盖导入（替换所选分区）</span>
                </label>
            </div>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:10px;">
                <input type="checkbox" id="cc-pbk-keep-secrets" checked style="margin:0;width:auto;" />
                <span>保留本机现有 API 密钥与端点（避免被备份中的空值覆盖）</span>
            </label>
            <div id="cc-pbk-diff-list" style="max-height:48vh;overflow-y:auto;display:flex;flex-direction:column;gap:5px;padding-right:2px;"></div>
        </div>
    `;

    dialog.open({
        title: '导入整插件配置',
        content,
        buttons: [
            { text: '取消', className: 'btn-secondary', onClick: (d) => d.close() },
            {
                text: '确认导入',
                className: 'btn-primary',
                onClick: async (d) => {
                    const root = d.dialog || doc;
                    const selected = Array.from(root.querySelectorAll('[data-imp-sec]:checked'))
                        .map(el => el.getAttribute('data-imp-sec'))
                        .filter(Boolean);
                    if (selected.length === 0) {
                        showToast(doc, '请至少选择一个要导入的分区', 'warning');
                        return;
                    }
                    const mode = root.querySelector('input[name="cc-pbk-mode"]:checked')?.value === 'overwrite' ? 'overwrite' : 'merge';
                    const preserveLocalSecrets = Boolean(root.querySelector('#cc-pbk-keep-secrets')?.checked);
                    try {
                        const res = await applyPluginBackupImport(envelope, {
                            selectedSectionIds: selected,
                            mode,
                            preserveLocalSecrets,
                        });
                        if (res.failed.length > 0) {
                            showToast(doc, `导入完成：成功 ${res.applied.length} 项，失败 ${res.failed.length} 项（${res.failed.map(f => f.id).join('、')}）`, 'warning');
                        } else {
                            showToast(doc, `已导入 ${res.applied.length} 个分区，建议刷新页面确保全部视图生效`, 'success');
                        }
                        d.close();
                        onApplied?.(res);
                    } catch (err) {
                        errorLog('[PluginBackup] 导入失败:', err);
                        showToast(doc, `导入失败：${err?.message || err}`, 'error');
                    }
                },
            },
        ],
    });

    const root = dialog.dialog || doc;
    const diffList = root.querySelector('#cc-pbk-diff-list');
    const keepSecretsCb = root.querySelector('#cc-pbk-keep-secrets');
    const checkedIds = new Set(presentDefs.map(d => d.id));

    const renderDiff = () => {
        if (!diffList) return;
        const mode = root.querySelector('input[name="cc-pbk-mode"]:checked')?.value === 'overwrite' ? 'overwrite' : 'merge';
        const preserveLocalSecrets = Boolean(keepSecretsCb?.checked);
        const { items } = computePluginBackupDiffSummary(
            currentSections,
            envelope.sections || {},
            presentDefs.map(d => d.id),
            { mode, preserveLocalSecrets },
        );

        diffList.innerHTML = items.map((it) => {
            const isChecked = checkedIds.has(it.id);
            const badgeColor = it.status === 'unchanged'
                ? 'rgba(148,163,184,0.22)'
                : (it.status === 'added' ? 'rgba(16,185,129,0.2)' : 'rgba(245,158,11,0.2)');
            const badgeText = it.status === 'unchanged' ? '无变更' : (it.status === 'added' ? '新增' : '有变更');
            return `
                <label style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:6px;border:1px solid var(--border-color);cursor:pointer;">
                    <input type="checkbox" data-imp-sec="${escapeHtml(it.id)}" ${isChecked ? 'checked' : ''} style="margin:0;width:auto;" />
                    <div style="flex:1;min-width:0;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <strong style="font-size:12px;">${escapeHtml(it.label)}</strong>
                            <span style="padding:0 5px;border-radius:4px;font-size:10px;background:${badgeColor};">${badgeText}</span>
                        </div>
                        <div style="font-size:11px;opacity:0.72;margin-top:2px;">
                            本机：${escapeHtml(it.currentSummary)} → 备份：${escapeHtml(it.incomingSummary)} · <b>${escapeHtml(it.diffDetail)}</b>
                        </div>
                    </div>
                </label>
            `;
        }).join('');

        diffList.querySelectorAll('[data-imp-sec]').forEach((cb) => {
            cb.addEventListener('change', () => {
                const id = cb.getAttribute('data-imp-sec');
                if (cb.checked) checkedIds.add(id);
                else checkedIds.delete(id);
            });
        });
    };

    root.querySelectorAll('input[name="cc-pbk-mode"]').forEach(r => r.addEventListener('change', renderDiff));
    keepSecretsCb?.addEventListener('change', renderDiff);
    renderDiff();
}
