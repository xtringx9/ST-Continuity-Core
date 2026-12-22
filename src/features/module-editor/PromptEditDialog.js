// 提示词库：共享提示词编辑弹窗 + 粘贴文本解析工具
// 供提示词库页面（以及后续其他入口）复用；按组类型渲染字段（simple 仅文本公共字段 / generator 追加高级字段）

import { IframeDialog } from '../../shared/IframeDialog.js';
import { mountTagEditor } from '../../shared/TagPicker.js';
import { showToast } from '../../shared/Toast.js';
import { translate } from '../../../../../../i18n.js';
import { errorLog } from '../../utils/logger.js';
import {
    POST_ACTION_TYPES,
    POST_ACTION_TYPE_LABELS,
    normalizePromptPostAction,
    isDefaultPostAction,
} from '../../services/postActionCore.js';
import {
    PRE_ACTION_TYPES,
    PRE_ACTION_TYPE_LABELS,
    PRE_ACTION_FIELD_TYPES,
    PRE_ACTION_FIELD_TYPE_LABELS,
    PRE_ACTION_FALLBACK_PLACEMENTS,
    PRE_ACTION_FALLBACK_LABELS,
    createDefaultPreActionField,
    normalizePromptPreAction,
    isDefaultPreAction,
    getFieldPlaceholderToken,
} from '../../services/preActionCore.js';
import {
    ready as postActionStoreReady,
    getPostActions,
} from '../../singleton/postActionStore.js';
import { openPostActionManagerDialog } from './PostActionManagerDialog.js';

/** 当前环境能否读剪贴板（非安全上下文不渲染粘贴按钮） */
export function canReadClipboard() {
    return !!(window.isSecureContext && navigator.clipboard?.readText);
}

/** 把剪贴板文本写进目标 textarea（iframe 内回退父窗口剪贴板，失败提示手动粘贴） */
export async function pasteIntoTextarea(textarea) {
    if (!textarea) return;
    const readers = [
        () => navigator.clipboard,
        () => window.parent?.navigator?.clipboard,
    ];
    let lastError = '';
    for (const getClipboard of readers) {
        try {
            const clipboard = getClipboard();
            if (!clipboard?.readText) continue;
            const text = await clipboard.readText();
            if (!text || !text.trim()) {
                showToast(translate('ccore_gen_prompt_clipboard_empty'), 'warning');
                return;
            }
            textarea.value = text;
            return;
        } catch (e) {
            lastError = e?.name || 'Error';
            errorLog('粘贴：读取剪贴板失败', e);
        }
    }
    showToast(`${translate('ccore_gen_prompt_paste_failed')}${lastError ? `（${lastError}）` : ''}`, 'warning');
    textarea.focus();
    textarea.select();
}

/** 解析组：头部键名 → 提示词字段（大小写/空格/下划线/连字符归一后比对） */
const PROMPT_IMPORT_KEYS = {
    '标题': 'label', '名称': 'label', 'title': 'label', 'name': 'label',
    '来源': 'source', '出处': 'source', '作者': 'source', 'source': 'source', 'author': 'source',
    '来源url': 'sourceUrl', '来源链接': 'sourceUrl', '链接': 'sourceUrl', 'url': 'sourceUrl', 'link': 'sourceUrl',
    '标签': 'tags', 'tags': 'tags',
};

function normalizePromptImportKey(key) {
    return String(key ?? '').trim().toLowerCase().replace(/[\s_-]/g, '');
}

function splitPromptImportTags(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return [];
    const parts = text.split(/[,，、;；]/);
    const list = parts.length > 1 ? parts : text.split(/\s+/);
    return [...new Set(list.map(t => t.trim().replace(/^#/, '')).filter(Boolean))];
}

function stripPromptImportFence(text) {
    const matched = String(text ?? '').match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
    return (matched ? matched[1] : String(text ?? '')).trim();
}

function promptLabelFromContent(content) {
    const first = String(content ?? '').split('\n').map(line => line.trim()).find(Boolean) || '';
    return first.replace(/^[#>*\-•\s]+/, '').slice(0, 40).trim();
}

function promptSourceFromUrl(url) {
    try {
        return new URL(url).hostname.replace(/^www\./i, '');
    } catch {
        return '';
    }
}

/**
 * 解析粘贴文本 → { label, source, sourceUrl, content, tags }。
 * @param {string} raw
 * @returns {{label:string, source:string, sourceUrl:string, content:string, tags:string[]}|null}
 */
export function parsePromptImportText(raw) {
    const text = String(raw ?? '').replace(/\r\n?/g, '\n');
    const trimmed = text.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('{')) {
        try {
            const data = JSON.parse(trimmed);
            if (data && typeof data === 'object' && !Array.isArray(data)) {
                const pick = (...keys) => {
                    for (const key of keys) {
                        const value = data[key];
                        if (typeof value === 'string' && value.trim()) return value.trim();
                    }
                    return '';
                };
                const parsed = {
                    label: pick('title', 'label', 'name'),
                    source: pick('source', 'author'),
                    sourceUrl: pick('sourceUrl', 'source_url', 'url', 'link'),
                    content: stripPromptImportFence(pick('content', 'prompt', 'body', 'text')),
                    tags: Array.isArray(data.tags)
                        ? [...new Set(data.tags.map(t => String(t ?? '').trim()).filter(Boolean))]
                        : splitPromptImportTags(pick('tags')),
                };
                if (!parsed.label && parsed.content) parsed.label = promptLabelFromContent(parsed.content);
                return (parsed.label || parsed.content || parsed.sourceUrl) ? parsed : null;
            }
        } catch {
            // 不是合法 JSON → 落回文本格式
        }
    }

    const result = { label: '', source: '', sourceUrl: '', content: '', tags: [] };
    const lines = text.split('\n');
    const sepIndex = lines.findIndex(line => /^\s*(?:-{3,}|={3,})\s*$/.test(line));
    const sepHeader = sepIndex >= 0 ? lines.slice(0, sepIndex) : [];
    const sepHeaderHasKey = sepHeader.some(line => {
        const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
        return !!matched && !!PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])];
    });
    let headerLines;
    let bodyLines;

    if (sepIndex >= 0 && sepHeaderHasKey) {
        headerLines = sepHeader;
        bodyLines = lines.slice(sepIndex + 1);
    } else {
        const header = [];
        let cursor = 0;
        for (; cursor < lines.length; cursor++) {
            const line = lines[cursor];
            if (!line.trim()) {
                if (header.length) break;
                continue;
            }
            const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
            if (!matched || !PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])]) break;
            header.push(line);
        }
        if (!header.length) {
            if (/^https?:\/\/\S+$/i.test(trimmed)) {
                result.sourceUrl = trimmed;
                result.source = promptSourceFromUrl(trimmed);
                return result;
            }
            bodyLines = lines;
        } else {
            headerLines = header;
            bodyLines = lines.slice(cursor);
        }
    }

    (headerLines || []).forEach(line => {
        const matched = line.match(/^\s*([^:：]+)[:：]([\s\S]*)$/);
        if (!matched) return;
        const field = PROMPT_IMPORT_KEYS[normalizePromptImportKey(matched[1])];
        if (!field) return;
        const value = matched[2].trim();
        if (field === 'tags') result.tags = splitPromptImportTags(value);
        else result[field] = value;
    });

    result.content = stripPromptImportFence((bodyLines || []).join('\n').trim());
    if (!result.label && result.content) result.label = promptLabelFromContent(result.content);
    return (result.label || result.content || result.sourceUrl) ? result : null;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/**
 * 打开提示词编辑弹窗（提示词库统一弹窗，样式对齐旧版生成内容提示词弹窗）。
 * 字段按组类型渲染：simple 仅文本公共字段 + 角色；generator 追加来源/楼层记忆/引用。
 * @param {Document} doc iframe 文档
 * @param {Object} options
 * @param {'simple'|'generator'|string} options.groupType 组类型（决定字段）
 * @param {string} [options.groupRole] 所属组 role（用于展示继承值）
 * @param {Object} options.prompt 初始提示词对象（新增时可为空对象）
 * @param {string[]} [options.allTags] 标签候选池
 * @param {boolean} [options.isEdit]
 * @param {(data:Object)=>void} options.onSave 确认回调
 * @param {()=>void} [options.onDelete] 删除回调（提供时显示删除按钮；确认流程由调用方处理）
 */
export function openPromptEditDialog(doc, options) {
    const {
        groupType = 'simple',
        groupRole = 'user',
        groupId = '',
        groupOptions = [],
        prompt = {},
        allTags = [],
        isEdit = false,
        onSave,
        onDelete,
    } = options;
    const isGenerator = groupType === 'generator';
    const isText = groupType === 'simple' || groupType === 'generator';
    const dlg = new IframeDialog(doc);
    const selectedTags = new Set(prompt.tags || []);
    let tagEditor = null;
    const preAction = normalizePromptPreAction(prompt.preAction);
    let draftPreFields = preAction.type === 'prompt_input'
        ? preAction.fields.map(f => ({ ...f, options: [...(f.options || [])] }))
        : [createDefaultPreActionField(0)];
    const postAction = normalizePromptPostAction(prompt.postAction);
    const floorBaseVal = `${prompt.floorRange?.startBase === 'target' ? 'target' : 'first'}-${prompt.floorRange?.endBase === 'target' ? 'target' : 'latest'}`;

    const inputStyle = 'min-width:0;box-sizing:border-box;padding:8px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;';
    const selectSmallStyle = 'padding:4px 6px;font-size:13px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;';
    const textareaSmallStyle = 'width:100%;box-sizing:border-box;padding:6px;font-size:12px;font-family:inherit;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border-color);border-radius:6px;resize:vertical;';

    const roleGroupHtml = isText ? `
        <div class="cc-prompt-side-group">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">消息角色</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-role" style="${selectSmallStyle}">
                        <option value="" ${!prompt.role ? 'selected' : ''}>继承组（${escapeHtml(groupRole || 'user')}）</option>
                        <option value="user" ${prompt.role === 'user' ? 'selected' : ''}>user</option>
                        <option value="assistant" ${prompt.role === 'assistant' ? 'selected' : ''}>assistant</option>
                        <option value="system" ${prompt.role === 'system' ? 'selected' : ''}>system</option>
                    </select>
                </div>
            </div>
        </div>` : '';

    const moveGroupHtml = (isEdit && isText && Array.isArray(groupOptions) && groupOptions.length > 1) ? `
        <div class="cc-prompt-side-group">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">所属提示词组</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-group" style="${selectSmallStyle}width:100%;" title="更改后保存会把提示词移动到目标组（保留原 ID 与引用关系）">
                        ${groupOptions.map(g => `<option value="${escapeHtml(g.id)}" ${g.id === groupId ? 'selected' : ''}>${escapeHtml(g.name || '未命名提示词组')}（${g.type === 'generator' ? '完整提示词' : '简单提示词'}）</option>`).join('')}
                    </select>
                </div>
            </div>
        </div>` : '';

    const floorGroupHtml = isGenerator ? `
        <div class="cc-prompt-side-group" title="${escapeHtml(translate('ccore_gen_prompt_floor_mode_title'))}">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_floor_mode'))}</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-floor-mode" style="${selectSmallStyle}">
                        <option value="current" ${prompt.floorMode === 'latest' || prompt.floorMode === 'range' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_prompt_floor_current'))}</option>
                        <option value="latest" ${prompt.floorMode === 'latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_latest'))}</option>
                        <option value="range" ${prompt.floorMode === 'range' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_range'))}</option>
                    </select>
                    <span id="dlg-prompt-floor-range" title="${escapeHtml(translate('ccore_gen_prompt_floor_range_hint'))}" style="display:${prompt.floorMode === 'range' ? 'inline-flex' : 'none'};align-items:center;gap:4px;">
                        <input type="number" id="dlg-prompt-floor-start" min="0" max="100" step="1" value="${escapeHtml(String(prompt.floorRange?.start ?? 0))}"
                            style="width:58px;${selectSmallStyle}">
                        <span>% –</span>
                        <input type="number" id="dlg-prompt-floor-end" min="0" max="100" step="1" value="${escapeHtml(String(prompt.floorRange?.end ?? 100))}"
                            style="width:58px;${selectSmallStyle}">
                        <span>%</span>
                        <select id="dlg-prompt-floor-base" title="${escapeHtml(translate('ccore_gen_prompt_floor_base_hint'))}"
                            style="${selectSmallStyle}">
                            <option value="first-latest" ${floorBaseVal === 'first-latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_first_latest'))}</option>
                            <option value="first-target" ${floorBaseVal === 'first-target' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_first_target'))}</option>
                            <option value="target-latest" ${floorBaseVal === 'target-latest' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_target_latest'))}</option>
                            <option value="target-target" ${floorBaseVal === 'target-target' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_floor_base_target_target'))}</option>
                        </select>
                    </span>
                </div>
            </div>
        </div>` : '';

    const refsGroupHtml = isGenerator ? `
        <div class="cc-prompt-side-group">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_refs'))}</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-refs-mode" style="${selectSmallStyle}">
                        <option value="none" ${prompt.refsMode === 'custom' ? '' : 'selected'}>${escapeHtml(translate('ccore_gen_prompt_refs_none'))}</option>
                        <option value="custom" ${prompt.refsMode === 'custom' ? 'selected' : ''}>${escapeHtml(translate('ccore_gen_prompt_refs_list'))}</option>
                    </select>
                </div>
            </div>
            <div id="dlg-prompt-refs-editor" style="display:${prompt.refsMode === 'custom' ? 'flex' : 'none'};gap:6px;">
                <textarea id="dlg-prompt-refs-prefix" rows="1" data-cc-ta-force="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_refs_prefix'))}"
                    style="${textareaSmallStyle}height:32px;min-height:32px;">${escapeHtml(prompt.refsPrefix || '')}</textarea>
                <textarea id="dlg-prompt-refs-suffix" rows="1" data-cc-ta-force="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_refs_suffix'))}"
                    style="${textareaSmallStyle}height:32px;min-height:32px;">${escapeHtml(prompt.refsSuffix || '')}</textarea>
            </div>
        </div>` : '';

    const preActionGroupHtml = isText ? `
        <div class="cc-prompt-side-group">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">发送前动作</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-pre-type" style="${selectSmallStyle}width:100%;">
                        ${PRE_ACTION_TYPES.map(t => `<option value="${t}" ${preAction.type === t ? 'selected' : ''}>${escapeHtml(PRE_ACTION_TYPE_LABELS[t] || t)}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div id="dlg-prompt-pre-wrap" style="display:${preAction.type === 'prompt_input' ? 'flex' : 'none'};flex-direction:column;gap:6px;margin-top:6px;">
                <select id="dlg-prompt-pre-placement" style="${selectSmallStyle}width:100%;">
                    ${PRE_ACTION_FALLBACK_PLACEMENTS.map(p => `<option value="${p}" ${preAction.fallbackPlacement === p ? 'selected' : ''}>${escapeHtml(PRE_ACTION_FALLBACK_LABELS[p] || p)}</option>`).join('')}
                </select>
                <div id="dlg-prompt-pre-fields" style="display:flex;flex-direction:column;gap:6px;"></div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                    <button type="button" class="btn-secondary" id="dlg-prompt-pre-add-field" style="font-size:11px;padding:3px 8px;">+ 添加字段</button>
                    <span id="dlg-prompt-pre-hint" style="font-size:11px;opacity:0.75;word-break:break-all;"></span>
                </div>
            </div>
        </div>` : '';

    const postActionGroupHtml = isText ? `
        <div class="cc-prompt-side-group">
            <div class="cc-prompt-inline-row">
                <div class="cc-tag-editor-title">返回后动作</div>
                <div class="cc-prompt-floor-row">
                    <select id="dlg-prompt-pa-type" style="${selectSmallStyle}width:100%;">
                        ${POST_ACTION_TYPES.map(t => `<option value="${t}" ${postAction.type === t ? 'selected' : ''}>${escapeHtml(POST_ACTION_TYPE_LABELS[t] || t)}</option>`).join('')}
                    </select>
                </div>
            </div>
            <div id="dlg-prompt-pa-target-wrap" style="display:${postAction.type === 'save_generator' ? 'flex' : 'none'};flex-direction:column;gap:4px;margin-top:6px;">
                <input type="text" id="dlg-prompt-pa-target" value="${escapeHtml(postAction.targetGenerator)}" placeholder="目标任务内部名（留空=当前任务）" style="${inputStyle}padding:4px 6px;font-size:12px;">
            </div>
            <div id="dlg-prompt-pa-write-wrap" style="display:${['save_generator', 'module_update', 'image_plan_merge', 'voice_plan_merge'].includes(postAction.type) ? 'flex' : 'none'};align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;">
                <select id="dlg-prompt-pa-write-mode" style="${selectSmallStyle}flex:1 1 auto;">
                    ${postAction.type === 'voice_plan_merge'
                        ? `<option value="append" ${!['replace_by_id', 'append_linked'].includes(postAction.writeMode) ? 'selected' : ''}>追加槽位</option><option value="replace_by_id" ${postAction.writeMode === 'replace_by_id' ? 'selected' : ''}>按槽位 ID 原地合并</option><option value="append_linked" ${postAction.writeMode === 'append_linked' ? 'selected' : ''}>保留旧方案并关联共享语音</option>`
                        : (postAction.type === 'image_plan_merge'
                            ? `<option value="append" ${postAction.writeMode !== 'replace_by_id' ? 'selected' : ''}>追加槽位</option><option value="replace_by_id" ${postAction.writeMode === 'replace_by_id' ? 'selected' : ''}>按槽位 ID 覆盖合并</option>`
                            : `<option value="append" ${postAction.writeMode !== 'overwrite' ? 'selected' : ''}>追加新版本</option><option value="overwrite" ${postAction.writeMode === 'overwrite' ? 'selected' : ''}>覆盖当前版本</option>`)}
                </select>
                <label style="display:${(postAction.type === 'image_plan_merge' || postAction.type === 'voice_plan_merge') ? 'none' : 'inline-flex'};align-items:center;gap:4px;font-size:12px;white-space:nowrap;">
                    <input type="checkbox" id="dlg-prompt-pa-confirm" ${postAction.confirmBeforeApply ? 'checked' : ''}>
                    执行前确认
                </label>
            </div>
            <div id="dlg-prompt-pa-script-wrap" style="display:${postAction.type === 'custom_script' ? 'flex' : 'none'};gap:6px;margin-top:6px;align-items:center;">
                <select id="dlg-prompt-pa-action-id" style="${selectSmallStyle}flex:1 1 auto;min-width:0;">
                    <option value="">（请选择脚本）</option>
                </select>
                <button type="button" class="btn-secondary" id="dlg-prompt-pa-manage" style="white-space:nowrap;font-size:12px;padding:4px 8px;">管理脚本…</button>
            </div>
        </div>` : '';

    const topRowHtml = isGenerator ? `
        <div class="cc-prompt-name-row">
            <input type="text" id="dlg-prompt-label" value="${escapeHtml(prompt.label || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_label_placeholder'))}"
                style="flex:3 1 0;${inputStyle}">
            <input type="text" id="dlg-prompt-source" value="${escapeHtml(prompt.source || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_source_placeholder'))}"
                title="${escapeHtml(translate('ccore_gen_prompt_source_title'))}"
                style="flex:2 1 0;${inputStyle}">
            <input type="text" id="dlg-prompt-source-url" value="${escapeHtml(prompt.sourceUrl || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_source_url_placeholder'))}"
                title="${escapeHtml(translate('ccore_gen_prompt_source_url_title'))}"
                style="flex:3 1 0;${inputStyle}">
        </div>` : `
        <div class="cc-prompt-name-row">
            <input type="text" id="dlg-prompt-label" value="${escapeHtml(prompt.label || '')}" placeholder="${escapeHtml(translate('ccore_gen_prompt_label_placeholder'))}"
                style="flex:1 1 0;${inputStyle}">
        </div>`;

    let heightObserver = null;
    dlg.open({
        title: translate(isEdit ? 'ccore_gen_prompt_edit' : 'ccore_gen_btn_add_prompt').replace(/^\+\s*/, ''),
        onClose: () => {
            heightObserver?.disconnect();
            heightObserver = null;
        },
        content: `
            <div style="display:flex;flex-direction:column;gap:10px;">
                ${topRowHtml}
                <div class="cc-prompt-split">
                    <div class="cc-prompt-split-main">
                        <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_label_tags'))}</div>
                        <div id="dlg-prompt-tag-editor"></div>
                    </div>
                    <div class="cc-prompt-split-side">
                        <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_settings_title'))}</div>
                        ${roleGroupHtml}
                        ${moveGroupHtml}
                        ${floorGroupHtml}
                        ${refsGroupHtml}
                        ${preActionGroupHtml}
                        ${postActionGroupHtml}
                        <div class="cc-prompt-side-group cc-prompt-side-bottom">
                            <div class="cc-prompt-inline-row">
                                <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_parse'))}</div>
                                <div class="cc-prompt-parse-row">
                                    <textarea id="dlg-prompt-parse-input" rows="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_parse_ph'))}"></textarea>
                                    ${canReadClipboard() ? `<button type="button" class="btn-secondary cc-prompt-parse-btn" id="dlg-prompt-paste-btn" title="${escapeHtml(translate('ccore_gen_prompt_paste_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_paste'))}</button>` : ''}
                                    <button type="button" class="btn-secondary cc-prompt-parse-btn" id="dlg-prompt-parse-btn" title="${escapeHtml(translate('ccore_gen_prompt_parse_btn_title'))}">${escapeHtml(translate('ccore_gen_prompt_parse'))}</button>
                                </div>
                            </div>
                        </div>
                        <div class="cc-prompt-side-group">
                            <div class="cc-prompt-inline-row">
                                <div class="cc-tag-editor-title">${escapeHtml(translate('ccore_gen_prompt_actions'))}</div>
                                <div class="cc-prompt-actions">
                                    <button type="button" class="btn-secondary" id="dlg-prompt-copy">${escapeHtml(translate('ccore_gen_prompt_copy'))}</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <textarea id="dlg-prompt-content" rows="12" data-cc-ta-force="1" placeholder="${escapeHtml(translate('ccore_gen_prompt_content_placeholder'))}"
                    style="width:100%;${inputStyle}min-height:220px;resize:vertical;">${escapeHtml(prompt.content || '')}</textarea>
            </div>
        `,
        buttons: [
            ...(isEdit && onDelete ? [{
                text: translate('ccore_gen_title_delete'),
                className: 'btn-secondary',
                align: 'left',
                onClick: () => {
                    dlg.close();
                    onDelete();
                },
            }] : []),
            { text: translate('ccore_btn_cancel'), className: 'btn-secondary', onClick: () => dlg.close() },
            {
                text: translate('ccore_btn_confirm'),
                className: 'btn-primary',
                onClick: () => {
                    const q = (sel) => dlg.dialogElement?.querySelector(sel);
                    const label = (q('#dlg-prompt-label')?.value || '').trim();
                    const content = (q('#dlg-prompt-content')?.value || '').trim();
                    const role = q('#dlg-prompt-role')?.value || '';
                    const tags = tagEditor ? tagEditor.getSelected() : [...selectedTags];
                    if (!label && !content) {
                        showToast(translate('ccore_gen_prompt_empty_hint'), 'warning');
                        return;
                    }
                    const data = { label, content, tags };
                    if (isText) {
                        data.role = ['user', 'assistant', 'system'].includes(role) ? role : '';
                        data.groupId = q('#dlg-prompt-group')?.value || groupId || '';
                        const preType = q('#dlg-prompt-pre-type')?.value || 'none';
                        if (preType === 'prompt_input') {
                            syncDraftPreFieldsFromDom();
                            const pre = normalizePromptPreAction({
                                type: 'prompt_input',
                                fallbackPlacement: q('#dlg-prompt-pre-placement')?.value || 'prepend',
                                fields: draftPreFields,
                            });
                            data.preAction = isDefaultPreAction(pre) ? null : pre;
                        } else {
                            data.preAction = null;
                        }
                        const pa = normalizePromptPostAction({
                            type: q('#dlg-prompt-pa-type')?.value || 'follow',
                            targetGenerator: q('#dlg-prompt-pa-target')?.value || '',
                            writeMode: q('#dlg-prompt-pa-write-mode')?.value || 'append',
                            confirmBeforeApply: Boolean(q('#dlg-prompt-pa-confirm')?.checked),
                            actionId: q('#dlg-prompt-pa-action-id')?.value || '',
                        });
                        data.postAction = isDefaultPostAction(pa) ? null : pa;
                    }
                    if (isGenerator) {
                        const readPct = (sel, fallback) => {
                            const n = Number(q(sel)?.value);
                            return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : fallback;
                        };
                        data.source = (q('#dlg-prompt-source')?.value || '').trim();
                        data.sourceUrl = (q('#dlg-prompt-source-url')?.value || '').trim();
                        const modeVal = q('#dlg-prompt-floor-mode')?.value;
                        data.floorMode = modeVal === 'latest' ? 'latest' : (modeVal === 'range' ? 'range' : 'current');
                        const baseVal = String(q('#dlg-prompt-floor-base')?.value || 'first-latest');
                        const [startBase, endBase] = baseVal === 'first-target' ? ['first', 'target']
                            : baseVal === 'target-latest' ? ['target', 'latest']
                                : baseVal === 'target-target' ? ['target', 'target']
                                    : ['first', 'latest'];
                        data.floorRange = {
                            start: readPct('#dlg-prompt-floor-start', 0),
                            end: readPct('#dlg-prompt-floor-end', 100),
                            startBase,
                            endBase,
                        };
                        const refsMode = q('#dlg-prompt-refs-mode')?.value === 'custom' ? 'custom' : 'none';
                        data.refsMode = refsMode;
                        data.refsPrefix = String(q('#dlg-prompt-refs-prefix')?.value ?? '');
                        data.refsSuffix = String(q('#dlg-prompt-refs-suffix')?.value ?? '');
                    }
                    dlg.close();
                    onSave(data);
                },
            },
        ],
    });

    const dlgContentEl = dlg.dialogElement?.querySelector('.iframe-dialog-content');
    if (dlgContentEl) dlgContentEl.style.width = 'min(94%, 640px)';

    const tagEditorEl = dlg.dialogElement?.querySelector('#dlg-prompt-tag-editor');
    if (tagEditorEl) {
        tagEditor = mountTagEditor(doc, tagEditorEl, { allTags, selected: [...selectedTags] });
    }

    // 左栏标签池高度跟随右栏「自然内容高度」（按子项累加，不用整栏 offsetHeight，
    // 避免右栏被拉伸后反过来把左栏无限撑高）；右栏较矮时保持 220px 保底
    const splitSideEl = dlg.dialogElement?.querySelector('.cc-prompt-split-side');
    const tagTitleEl = tagEditorEl?.previousElementSibling;
    const win = doc.defaultView || window;
    const syncTagEditorHeight = () => {
        if (!tagEditorEl || !splitSideEl) return;
        const kids = [...splitSideEl.children];
        if (!kids.length) return;
        const gap = parseFloat(win.getComputedStyle(splitSideEl).rowGap || '0') || 0;
        const natural = kids.reduce((sum, el, i) => sum + el.offsetHeight + (i < kids.length - 1 ? gap : 0), 0);
        const titleStyle = tagTitleEl ? win.getComputedStyle(tagTitleEl) : null;
        const titleH = tagTitleEl
            ? tagTitleEl.offsetHeight + (parseFloat(titleStyle?.marginBottom || '0') || 0)
            : 0;
        const target = Math.max(220, Math.round(natural - titleH));
        tagEditorEl.style.height = `${target}px`;
    };
    const scheduleTagHeightSync = () => {
        const raf = win.requestAnimationFrame?.bind(win) || ((fn) => setTimeout(fn, 0));
        raf(() => syncTagEditorHeight());
    };
    if (tagEditorEl && splitSideEl) {
        if (typeof win.ResizeObserver === 'function') {
            heightObserver = new win.ResizeObserver(() => syncTagEditorHeight());
            heightObserver.observe(splitSideEl);
            [...splitSideEl.children].forEach(el => heightObserver.observe(el));
        }
        scheduleTagHeightSync();
    }

    // 联动：楼层记忆 / 引用
    const floorModeSel = dlg.dialogElement?.querySelector('#dlg-prompt-floor-mode');
    const floorRangeWrap = dlg.dialogElement?.querySelector('#dlg-prompt-floor-range');
    floorModeSel?.addEventListener('change', () => {
        if (floorRangeWrap) floorRangeWrap.style.display = floorModeSel.value === 'range' ? 'inline-flex' : 'none';
        scheduleTagHeightSync();
    });
    const refsModeSel = dlg.dialogElement?.querySelector('#dlg-prompt-refs-mode');
    const refsEditorEl = dlg.dialogElement?.querySelector('#dlg-prompt-refs-editor');
    refsModeSel?.addEventListener('change', () => {
        if (refsEditorEl) refsEditorEl.style.display = refsModeSel.value === 'custom' ? 'flex' : 'none';
        scheduleTagHeightSync();
    });

    // 联动：发送前动作（用户输入槽位）
    const preTypeSel = dlg.dialogElement?.querySelector('#dlg-prompt-pre-type');
    const preWrapEl = dlg.dialogElement?.querySelector('#dlg-prompt-pre-wrap');
    const preFieldsEl = dlg.dialogElement?.querySelector('#dlg-prompt-pre-fields');
    const preAddFieldBtn = dlg.dialogElement?.querySelector('#dlg-prompt-pre-add-field');
    const preHintEl = dlg.dialogElement?.querySelector('#dlg-prompt-pre-hint');
    const contentTa = dlg.dialogElement?.querySelector('#dlg-prompt-content');

    const syncDraftPreFieldsFromDom = () => {
        if (!preFieldsEl) return;
        const rows = [...preFieldsEl.querySelectorAll('[data-pre-row]')];
        if (!rows.length) return;
        draftPreFields = rows.map((row, idx) => {
            const type = row.querySelector('[data-f="type"]')?.value || 'textarea';
            const rawOpts = row.querySelector('[data-f="options"]')?.value || '';
            return {
                label: row.querySelector('[data-f="label"]')?.value || '',
                key: row.querySelector('[data-f="key"]')?.value || (idx === 0 ? 'input' : `field_${idx + 1}`),
                type,
                placeholder: row.querySelector('[data-f="placeholder"]')?.value || '',
                required: Boolean(row.querySelector('[data-f="required"]')?.checked),
                options: type === 'select' ? rawOpts.split(/[\r\n,，]+/).map(s => s.trim()).filter(Boolean) : [],
            };
        });
    };

    const insertPlaceholderAtCursor = (token) => {
        if (!contentTa || !token) return;
        const start = Number.isFinite(contentTa.selectionStart) ? contentTa.selectionStart : contentTa.value.length;
        const end = Number.isFinite(contentTa.selectionEnd) ? contentTa.selectionEnd : start;
        const val = contentTa.value || '';
        contentTa.value = `${val.slice(0, start)}${token}${val.slice(end)}`;
        const nextPos = start + token.length;
        contentTa.focus();
        try { contentTa.setSelectionRange(nextPos, nextPos); } catch { /* 忽略 */ }
    };

    const updatePreHint = () => {
        if (!preHintEl) return;
        const tokens = draftPreFields.map((f, idx) => getFieldPlaceholderToken(f, idx));
        preHintEl.textContent = tokens.length ? `占位符：${tokens.join(' / ')}` : '';
    };

    const renderPreFields = () => {
        if (!preFieldsEl) return;
        preFieldsEl.innerHTML = '';
        draftPreFields.forEach((field, idx) => {
            const row = doc.createElement('div');
            row.dataset.preRow = String(idx);
            row.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding:6px;border:1px solid var(--border-color);border-radius:6px;background:rgba(128,128,128,0.06);';
            const token = getFieldPlaceholderToken(field, idx);
            row.innerHTML = `
                <div style="display:flex;gap:4px;align-items:center;">
                    <input type="text" data-f="label" value="${escapeHtml(field.label || '')}" placeholder="显示名" style="flex:1 1 0;min-width:0;${selectSmallStyle}font-size:12px;">
                    <input type="text" data-f="key" value="${escapeHtml(field.key || '')}" placeholder="键名" title="占位符键名（英文/数字/下划线）" style="width:70px;${selectSmallStyle}font-size:12px;">
                    <button type="button" class="btn-secondary" data-act="insert" title="插入占位符 ${escapeHtml(token)}" style="font-size:11px;padding:2px 6px;white-space:nowrap;">插入</button>
                    <button type="button" class="btn-secondary" data-act="remove" title="移除字段" style="font-size:11px;padding:2px 6px;" ${draftPreFields.length <= 1 ? 'disabled' : ''}>×</button>
                </div>
                <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                    <select data-f="type" style="${selectSmallStyle}font-size:11px;">
                        ${PRE_ACTION_FIELD_TYPES.map(ft => `<option value="${ft}" ${field.type === ft ? 'selected' : ''}>${escapeHtml(PRE_ACTION_FIELD_TYPE_LABELS[ft] || ft)}</option>`).join('')}
                    </select>
                    <input type="text" data-f="placeholder" value="${escapeHtml(field.placeholder || '')}" placeholder="输入提示语" style="flex:1 1 0;min-width:80px;${selectSmallStyle}font-size:11px;">
                    <label style="display:inline-flex;align-items:center;gap:3px;font-size:11px;white-space:nowrap;">
                        <input type="checkbox" data-f="required" ${field.required ? 'checked' : ''}>必填
                    </label>
                </div>
                <input type="text" data-f="options" value="${escapeHtml((field.options || []).join(', '))}" placeholder="下拉选项（逗号分隔）" style="display:${field.type === 'select' ? 'block' : 'none'};${selectSmallStyle}font-size:11px;width:100%;box-sizing:border-box;">
            `;
            row.querySelector('[data-f="key"]')?.addEventListener('input', () => {
                syncDraftPreFieldsFromDom();
                updatePreHint();
                const insBtn = row.querySelector('[data-act="insert"]');
                if (insBtn) insBtn.title = `插入占位符 ${getFieldPlaceholderToken(draftPreFields[idx], idx)}`;
            });
            row.querySelector('[data-f="type"]')?.addEventListener('change', (e) => {
                const optsInput = row.querySelector('[data-f="options"]');
                if (optsInput) optsInput.style.display = e.target.value === 'select' ? 'block' : 'none';
                syncDraftPreFieldsFromDom();
                scheduleTagHeightSync();
            });
            row.querySelector('[data-act="insert"]')?.addEventListener('click', () => {
                syncDraftPreFieldsFromDom();
                insertPlaceholderAtCursor(getFieldPlaceholderToken(draftPreFields[idx], idx));
            });
            row.querySelector('[data-act="remove"]')?.addEventListener('click', () => {
                if (draftPreFields.length <= 1) return;
                syncDraftPreFieldsFromDom();
                draftPreFields.splice(idx, 1);
                renderPreFields();
                scheduleTagHeightSync();
            });
            preFieldsEl.appendChild(row);
        });
        updatePreHint();
    };

    const syncPreVisibility = () => {
        const enabled = preTypeSel?.value === 'prompt_input';
        if (preWrapEl) preWrapEl.style.display = enabled ? 'flex' : 'none';
        if (enabled) renderPreFields();
        scheduleTagHeightSync();
    };
    if (preTypeSel) {
        preTypeSel.addEventListener('change', syncPreVisibility);
        if (preAction.type === 'prompt_input') renderPreFields();
    }
    preAddFieldBtn?.addEventListener('click', () => {
        syncDraftPreFieldsFromDom();
        draftPreFields.push(createDefaultPreActionField(draftPreFields.length));
        renderPreFields();
        scheduleTagHeightSync();
    });

    // 联动：返回后动作
    const paTypeSel = dlg.dialogElement?.querySelector('#dlg-prompt-pa-type');
    const paTargetWrap = dlg.dialogElement?.querySelector('#dlg-prompt-pa-target-wrap');
    const paWriteWrap = dlg.dialogElement?.querySelector('#dlg-prompt-pa-write-wrap');
    const paWriteModeSel = dlg.dialogElement?.querySelector('#dlg-prompt-pa-write-mode');
    const paConfirmLabel = dlg.dialogElement?.querySelector('#dlg-prompt-pa-confirm')?.closest('label');
    const paScriptWrap = dlg.dialogElement?.querySelector('#dlg-prompt-pa-script-wrap');
    const paActionIdSel = dlg.dialogElement?.querySelector('#dlg-prompt-pa-action-id');
    const paManageBtn = dlg.dialogElement?.querySelector('#dlg-prompt-pa-manage');

    const refreshPaScriptOptions = async (preferredId = '') => {
        if (!paActionIdSel) return;
        await postActionStoreReady().catch(() => {});
        const actions = getPostActions();
        const keep = preferredId || paActionIdSel.value || postAction.actionId || '';
        paActionIdSel.innerHTML = `<option value="">（请选择脚本）</option>` + actions.map((a) =>
            `<option value="${escapeHtml(a.id)}" ${a.id === keep ? 'selected' : ''}>${escapeHtml(a.name)}${a.trusted ? '' : '（未信任）'}</option>`
        ).join('');
    };

    const syncPaVisibility = () => {
        const t = paTypeSel?.value || 'follow';
        if (paTargetWrap) paTargetWrap.style.display = t === 'save_generator' ? 'flex' : 'none';
        if (paWriteWrap) paWriteWrap.style.display = ['save_generator', 'module_update', 'image_plan_merge', 'voice_plan_merge'].includes(t) ? 'flex' : 'none';
        if (paConfirmLabel) paConfirmLabel.style.display = (t === 'image_plan_merge' || t === 'voice_plan_merge') ? 'none' : 'inline-flex';
        if (paScriptWrap) paScriptWrap.style.display = t === 'custom_script' ? 'flex' : 'none';
        if (paWriteModeSel) {
            const cur = paWriteModeSel.value;
            if (t === 'voice_plan_merge') {
                paWriteModeSel.innerHTML = `<option value="append" ${!['replace_by_id', 'append_linked'].includes(cur) ? 'selected' : ''}>追加槽位</option><option value="replace_by_id" ${cur === 'replace_by_id' ? 'selected' : ''}>按槽位 ID 原地合并</option><option value="append_linked" ${cur === 'append_linked' ? 'selected' : ''}>保留旧方案并关联共享语音</option>`;
            } else if (t === 'image_plan_merge') {
                paWriteModeSel.innerHTML = `<option value="append" ${cur !== 'replace_by_id' ? 'selected' : ''}>追加槽位</option><option value="replace_by_id" ${cur === 'replace_by_id' ? 'selected' : ''}>按槽位 ID 覆盖合并</option>`;
            } else {
                paWriteModeSel.innerHTML = `<option value="append" ${cur !== 'overwrite' ? 'selected' : ''}>追加新版本</option><option value="overwrite" ${cur === 'overwrite' ? 'selected' : ''}>覆盖当前版本</option>`;
            }
        }
        if (t === 'custom_script') refreshPaScriptOptions();
        scheduleTagHeightSync();
    };
    if (paTypeSel) {
        paTypeSel.addEventListener('change', syncPaVisibility);
        if (postAction.type === 'custom_script') refreshPaScriptOptions(postAction.actionId);
    }
    paManageBtn?.addEventListener('click', () => {
        openPostActionManagerDialog(doc, {
            onChanged: () => refreshPaScriptOptions(),
        });
    });

    // 解析粘贴内容
    const parseInputEl = dlg.dialogElement?.querySelector('#dlg-prompt-parse-input');
    const pasteBtn = dlg.dialogElement?.querySelector('#dlg-prompt-paste-btn');
    const parseBtn = dlg.dialogElement?.querySelector('#dlg-prompt-parse-btn');
    pasteBtn?.addEventListener('click', () => pasteIntoTextarea(parseInputEl));
    parseBtn?.addEventListener('click', () => {
        const parsed = parsePromptImportText(parseInputEl?.value || '');
        if (!parsed) {
            showToast(translate('ccore_gen_prompt_parse_empty'), 'warning');
            return;
        }
        const fill = (sel, value) => {
            const el = dlg.dialogElement?.querySelector(sel);
            if (el && value) el.value = value;
        };
        fill('#dlg-prompt-label', parsed.label);
        fill('#dlg-prompt-source', parsed.source);
        fill('#dlg-prompt-source-url', parsed.sourceUrl);
        fill('#dlg-prompt-content', parsed.content);
        if (parsed.tags.length && tagEditorEl) {
            const merged = [...new Set([...(tagEditor ? tagEditor.getSelected() : []), ...parsed.tags])];
            tagEditor = mountTagEditor(doc, tagEditorEl, { allTags, selected: merged });
        }
        if (parseInputEl) parseInputEl.value = '';
        showToast(translate('ccore_gen_prompt_parse_done'), 'info');
    });

    // 复制正文（HTTP 局域网 clipboard 不可用 → 回退 execCommand）
    const copyBtn = dlg.dialogElement?.querySelector('#dlg-prompt-copy');
    copyBtn?.addEventListener('click', async () => {
        const text = dlg.dialogElement?.querySelector('#dlg-prompt-content')?.value || '';
        if (!text) return;
        try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
            else throw new Error('clipboard unavailable');
        } catch {
            const ta = doc.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            doc.body.appendChild(ta);
            ta.select();
            try { doc.execCommand('copy'); } catch { /* 忽略 */ }
            ta.remove();
        }
        showToast(translate('ccore_gen_prompt_copied'), 'info');
    });
}
