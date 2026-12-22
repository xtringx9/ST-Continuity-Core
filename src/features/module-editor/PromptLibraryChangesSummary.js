// 提示词库保存确认摘要：对比上次保存的库快照与当前草稿，生成 HTML 差异并返回需清理的引用 id。
// 仅比较提示词库自身数据；模块/生成内容上的配置引用清理在保存成功后由调用方处理。

import {
    POST_ACTION_TYPE_LABELS,
    normalizePromptPostAction,
    isDefaultPostAction,
} from '../../services/postActionCore.js';
import {
    normalizePromptPreAction,
    isDefaultPreAction,
    formatPreActionSummary,
} from '../../services/preActionCore.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const GROUP_TYPE_LABELS = { simple: '简单提示词', generator: '完整提示词', image: '图像预设' };
const QUICK_REPLY_MODE_LABELS = { none: '不显示', items: '逐条按钮', group: '组按钮' };
const QUICK_REPLY_ACTION_LABELS = { insert: '填入输入框', send: '直接发送' };
const PROMPT_FIELD_LABELS = {
    label: '标题',
    content: '正文',
    tags: '标签',
    role: '角色',
    source: '来源',
    sourceUrl: '来源链接',
    floorMode: '楼层模式',
    floorRange: '楼层范围',
    refsMode: '引用模式',
    refsPrefix: '引用前置',
    refsSuffix: '引用后置',
    preAction: '发送前动作',
    postAction: '返回后动作',
};

function cloneJson(value) {
    try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

function sameJson(a, b) {
    return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function promptDisplayName(prompt, index = 0) {
    return prompt?.label || `#${index + 1}`;
}

function normalizePreActionForDiff(value) {
    if (!value || isDefaultPreAction(value)) return null;
    return normalizePromptPreAction(value);
}

function normalizePostActionForDiff(value) {
    if (!value || isDefaultPostAction(value)) return null;
    return normalizePromptPostAction(value);
}

function formatPostActionSummary(value) {
    const norm = normalizePromptPostAction(value);
    const label = POST_ACTION_TYPE_LABELS[norm.type] || norm.type;
    if (norm.type === 'follow') return label;
    const extras = [];
    if (norm.type === 'save_generator') {
        extras.push(`目标: ${norm.targetGenerator || '当前任务'}`);
    }
    if (norm.type === 'image_slot_update' || norm.type === 'voice_slot_update') {
        return label;
    }
    if (norm.type === 'voice_plan_merge') {
        const modeText = norm.writeMode === 'replace_by_id'
            ? '按槽位 ID 原地合并'
            : (norm.writeMode === 'append_linked' ? '保留旧方案并关联共享语音' : '追加槽位');
        extras.push(modeText);
    } else if (norm.type === 'image_plan_merge') {
        extras.push(norm.writeMode === 'replace_by_id' ? '按槽位 ID 覆盖' : '追加槽位');
    } else if (norm.type === 'save_generator' || norm.type === 'module_update') {
        extras.push(norm.writeMode === 'overwrite' ? '覆盖' : '追加');
        if (norm.confirmBeforeApply) extras.push('执行前确认');
    } else if (norm.type === 'custom_script') {
        extras.push(`ID: ${norm.actionId || '未选择'}`);
    }
    return extras.length ? `${label}（${extras.join('，')}）` : label;
}

function formatValueForField(field, value) {
    if (field === 'preAction') {
        return escapeHtml(formatPreActionSummary(value));
    }
    if (field === 'postAction') {
        return escapeHtml(formatPostActionSummary(value));
    }
    if (field === 'content') {
        const s = String(value ?? '');
        if (!s) return '(空)';
        const brief = s.length > 28 ? `${s.slice(0, 28)}…` : s;
        return `<details style="display:inline-block;max-width:100%;"><summary style="display:inline;">${escapeHtml(brief)}（${s.length} 字）</summary><pre style="margin-top:4px;padding:5px;background:rgba(0,0,0,0.1);border-radius:3px;white-space:pre-wrap;word-break:break-all;">${escapeHtml(s)}</pre></details>`;
    }
    if (Array.isArray(value)) {
        return value.length ? escapeHtml(value.join('、')) : '(空)';
    }
    if (value && typeof value === 'object') {
        const text = JSON.stringify(value);
        return escapeHtml(text.length > 60 ? `${text.slice(0, 60)}…` : text);
    }
    const s = String(value ?? '');
    return escapeHtml(s || '(空)');
}

function listPromptNames(prompts) {
    if (!prompts.length) return '';
    return '<ul>' + prompts.map(p => `<li>${escapeHtml(p)}</li>`).join('') + '</ul>';
}

/**
 * @param {Object} original 上次保存的提示词库快照
 * @param {Object} current 当前草稿
 * @returns {{html:string, hasChanges:boolean, deletedGroupIds:string[], deletedPromptIds:string[]}}
 */
export function generatePromptLibraryChangesSummary(original, current) {
    const origGroups = Array.isArray(original?.groups) ? original.groups : [];
    const curGroups = Array.isArray(current?.groups) ? current.groups : [];
    const origGroupMap = new Map(origGroups.map((g, i) => [g.id, { group: g, index: i }]));
    const curGroupMap = new Map(curGroups.map((g, i) => [g.id, { group: g, index: i }]));

    const addedGroups = curGroups.filter(g => !origGroupMap.has(g.id));
    const deletedGroups = origGroups.filter(g => !curGroupMap.has(g.id));
    const deletedGroupIds = deletedGroups.map(g => g.id).filter(Boolean);
    const deletedGroupIdSet = new Set(deletedGroupIds);

    const origPrompts = new Map();
    const curPrompts = new Map();
    origGroups.forEach((g, gi) => {
        (g.prompts || []).forEach((p, pi) => {
            if (p?.id) origPrompts.set(p.id, { group: g, prompt: p, index: pi, groupIndex: gi });
        });
    });
    curGroups.forEach((g, gi) => {
        (g.prompts || []).forEach((p, pi) => {
            if (p?.id) curPrompts.set(p.id, { group: g, prompt: p, index: pi, groupIndex: gi });
        });
    });

    const deletedPromptIds = [...origPrompts.keys()].filter(id => !curPrompts.has(id));
    const addedPrompts = [];
    const movedPrompts = [];
    const modifiedPrompts = [];

    const groupsAddedHtml = [];
    const groupsDeletedHtml = [];
    const groupModifiedHtml = [];
    const promptOrderChangedGroups = [];
    const groupOrderChanged = origGroups.length === curGroups.length
        && origGroups.length > 1
        && origGroups.some((g, i) => curGroups[i]?.id !== g.id);

    curGroups.forEach((g) => {
        const orig = origGroupMap.get(g.id)?.group;
        if (!orig) {
            groupsAddedHtml.push(`${g.name || '未命名提示词组'}（${GROUP_TYPE_LABELS[g.type] || g.type || '未知'}，${(g.prompts || []).length} 条）`);
            return;
        }
        const origIds = (orig.prompts || []).map(p => p?.id).filter(Boolean);
        const curIds = (g.prompts || []).map(p => p?.id).filter(Boolean);
        const curIdSet = new Set(curIds);
        const origIdSet = new Set(origIds);
        const origCommon = origIds.filter(id => curIdSet.has(id));
        const curCommon = curIds.filter(id => origIdSet.has(id));
        if (origCommon.length > 1 && origCommon.some((id, i) => curCommon[i] !== id)) {
            promptOrderChangedGroups.push(g.name || '未命名提示词组');
        }
        const metaChanges = [];
        if ((orig.name || '') !== (g.name || '')) metaChanges.push(`名称：${escapeHtml(orig.name || '未命名提示词组')} → ${escapeHtml(g.name || '未命名提示词组')}`);
        if ((orig.type || '') !== (g.type || '')) metaChanges.push(`类型：${GROUP_TYPE_LABELS[orig.type] || orig.type} → ${GROUP_TYPE_LABELS[g.type] || g.type}`);
        if ((orig.role || 'user') !== (g.role || 'user')) metaChanges.push(`默认角色：${escapeHtml(orig.role || 'user')} → ${escapeHtml(g.role || 'user')}`);
        if ((orig.defaultPromptId || '') !== (g.defaultPromptId || '')) {
            const oldP = (orig.prompts || []).find(p => p.id === orig.defaultPromptId);
            const newP = (g.prompts || []).find(p => p.id === g.defaultPromptId);
            metaChanges.push(`默认提示词：${escapeHtml(oldP ? promptDisplayName(oldP) : '自动：首条')} → ${escapeHtml(newP ? promptDisplayName(newP) : '自动：首条')}`);
        }
        const oldQrMode = orig.quickReplyMode || 'none';
        const newQrMode = g.quickReplyMode || 'none';
        if (oldQrMode !== newQrMode) {
            metaChanges.push(`快速回复栏：${escapeHtml(QUICK_REPLY_MODE_LABELS[oldQrMode] || oldQrMode)} → ${escapeHtml(QUICK_REPLY_MODE_LABELS[newQrMode] || newQrMode)}`);
        }
        const oldQrAction = orig.quickReplyClickAction === 'send' ? 'send' : 'insert';
        const newQrAction = g.quickReplyClickAction === 'send' ? 'send' : 'insert';
        if (oldQrAction !== newQrAction) {
            metaChanges.push(`快速回复点击后：${escapeHtml(QUICK_REPLY_ACTION_LABELS[oldQrAction])} → ${escapeHtml(QUICK_REPLY_ACTION_LABELS[newQrAction])}`);
        }
        if (metaChanges.length) groupModifiedHtml.push(`${escapeHtml(g.name || '未命名提示词组')}<ul>${metaChanges.map(c => `<li>${c}</li>`).join('')}</ul>`);
    });

    deletedGroups.forEach((g) => {
        groupsDeletedHtml.push(`${g.name || '未命名提示词组'}（${GROUP_TYPE_LABELS[g.type] || g.type || '未知'}，${(g.prompts || []).length} 条）`);
    });

    curPrompts.forEach(({ group, prompt, index }, id) => {
        const origEntry = origPrompts.get(id);
        if (!origEntry) {
            addedPrompts.push(`${promptDisplayName(prompt, index)}（${group.name || '未命名提示词组'}）`);
            return;
        }
        if (origEntry.group.id !== group.id) {
            movedPrompts.push(`${promptDisplayName(prompt, index)}：${origEntry.group.name || '未命名提示词组'} → ${group.name || '未命名提示词组'}`);
        }
        const fieldDiffs = [];
        const fields = ['label', 'content', 'tags', 'role', 'source', 'sourceUrl', 'floorMode', 'floorRange', 'refsMode', 'refsPrefix', 'refsSuffix', 'preAction', 'postAction'];
        for (const field of fields) {
            const oldVal = field === 'preAction'
                ? normalizePreActionForDiff(origEntry.prompt[field])
                : (field === 'postAction' ? normalizePostActionForDiff(origEntry.prompt[field]) : origEntry.prompt[field]);
            const newVal = field === 'preAction'
                ? normalizePreActionForDiff(prompt[field])
                : (field === 'postAction' ? normalizePostActionForDiff(prompt[field]) : prompt[field]);
            if (!sameJson(oldVal, newVal)) {
                fieldDiffs.push({ field, oldValue: oldVal, newValue: newVal });
            }
        }
        if (fieldDiffs.length) {
            const detailItems = fieldDiffs.map(d => `<li><strong>${escapeHtml(PROMPT_FIELD_LABELS[d.field] || d.field)}</strong>：<span class="change-old">${formatValueForField(d.field, d.oldValue)}</span> → <span class="change-new">${formatValueForField(d.field, d.newValue)}</span></li>`).join('');
            modifiedPrompts.push({ name: `${promptDisplayName(prompt, index)}（${group.name || '未命名提示词组'}）`, html: `<li><strong>${escapeHtml(promptDisplayName(prompt, index))}</strong>（${escapeHtml(group.name || '未命名提示词组')}）<ul>${detailItems}</ul></li>` });
        }
    });

    // 删除的提示词：所在组整个被删时只在「删除提示词组」中展示，避免重复
    const deletedPromptNames = deletedPromptIds
        .map(id => origPrompts.get(id))
        .filter(entry => entry && !deletedGroupIdSet.has(entry.group.id))
        .map(({ group, prompt, index }) => `${promptDisplayName(prompt, index)}（${group.name || '未命名提示词组'}）`);

    const sections = [];
    if (groupsAddedHtml.length) {
        sections.push(`<h4>新增提示词组</h4>${listPromptNames(groupsAddedHtml)}`);
    }
    if (groupsDeletedHtml.length) {
        sections.push(`<h4>删除提示词组</h4>${listPromptNames(groupsDeletedHtml)}`);
    }
    if (groupModifiedHtml.length || groupOrderChanged) {
        let html = `<h4>修改提示词组</h4>`;
        if (groupOrderChanged) html += `<div class="change-details" style="font-size:0.9em;margin-bottom:4px;">提示词组顺序已调整</div>`;
        if (groupModifiedHtml.length) html += `<ul>${groupModifiedHtml.map(x => `<li>${x}</li>`).join('')}</ul>`;
        sections.push(html);
    }
    if (addedPrompts.length) sections.push(`<h4>新增提示词</h4>${listPromptNames(addedPrompts)}`);
    if (promptOrderChangedGroups.length) sections.push(`<h4>提示词顺序调整</h4>${listPromptNames(promptOrderChangedGroups)}`);
    if (movedPrompts.length) sections.push(`<h4>移动提示词</h4>${listPromptNames(movedPrompts)}`);
    if (deletedPromptNames.length) sections.push(`<h4>删除提示词</h4>${listPromptNames(deletedPromptNames)}`);
    if (modifiedPrompts.length) sections.push(`<h4>修改提示词</h4><ul>${modifiedPrompts.map(m => m.html).join('')}</ul>`);

    const hasChanges = sections.length > 0;
    return {
        html: hasChanges ? sections.join('') : '<p>没有需要保存的修改</p>',
        hasChanges,
        deletedGroupIds,
        deletedPromptIds,
    };
}
