import { translate } from '../../../../../../i18n.js';

import * as promptStore from '../../singleton/promptLibraryStore.js';

function escapeHtml(unsafe) {
    if (typeof unsafe !== 'string') {
        return unsafe;
    }
    return unsafe
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

/**
 * 格式化变更值为可读的HTML。
 * - 对长字符串使用可展开的 <details> 标签。
 * - 对数组显示其长度。
 * - 对其他值进行HTML转义。
 * @param {*} value - 要格式化的值
 * @param {number} length - 字符串截断长度
 * @returns {string} - 格式化后的HTML字符串
 */
/**
 * 格式化三态×前后置对象 { sync:{pre,post}, 'async-body':{pre,post}, 'async-alone':{pre,post} }。
 * 若提供 oldValue，只列出实际变化的 mode+字段（高亮差异）；否则列出所有非空项。
 * @param {Object} value 当前值
 * @param {number} length 截断长度
 * @param {Object} [oldValue] 旧值（用于差异对比）
 * @returns {string}
 */
function formatTristateObject(value, length, oldValue) {
    const modeLabels = { sync: 'sync', 'async-body': 'async-body', 'async-alone': 'async-alone' };
    const parts = [];
    const allModes = new Set([...Object.keys(value || {}), ...Object.keys(oldValue || {})]);
    for (const mode of allModes) {
        if (!modeLabels[mode]) continue;
        const cur = (value && value[mode]) || {};
        const old = (oldValue && oldValue[mode]) || {};
        const curPre = cur.pre || '';
        const curPost = cur.post || '';
        const curTag = cur.tag || '';
        const oldPre = old.pre || '';
        const oldPost = old.post || '';
        const oldTag = old.tag || '';
        if (curPre === oldPre && curPost === oldPost && curTag === oldTag) continue; // 该 mode 未变
        const label = modeLabels[mode];
        const partsForMode = [];
        if (curPre !== oldPre) partsForMode.push(`pre${curPre ? `[${curPre}]` : '(空)'}`);
        if (curPost !== oldPost) partsForMode.push(`post${curPost ? `[${curPost}]` : '(空)'}`);
        if (curTag !== oldTag) partsForMode.push(`tag${curTag ? `[${curTag}]` : '(空)'}`);
        if (partsForMode.length > 0) parts.push(`${label}: ${partsForMode.join(' ')}`);
    }
    const text = parts.length > 0 ? parts.join('; ') : '{}';
    if (text.length > length) {
        return `<details style="display: inline-block; cursor: pointer; max-width: 100%;">
                    <summary style="display: inline; white-space: nowrap; text-overflow: ellipsis; overflow: hidden;">${escapeHtml(text.substring(0, length))}...</summary>
                    <pre style="margin-top: 5px; padding: 5px; background: rgba(0,0,0,0.1); border-radius: 3px; white-space: pre-wrap; word-break: break-all;">${escapeHtml(text)}</pre>
                </details>`;
    }
    return escapeHtml(text);
}

function formatChangeValue(value, length = 50, oldValue) {
    if (value === undefined) {
        return 'N/A';
    }
    if (Array.isArray(value)) {
        return `[${value.length} ${translate('ccore_msg_items')}]`;
    }
    if (typeof value === 'string') {
        if (value.length > length) {
            // 使用 <details> 标签创建可展开的区域
            return `<details style="display: inline-block; cursor: pointer; max-width: 100%;">
                        <summary style="display: inline; white-space: nowrap; text-overflow: ellipsis; overflow: hidden;">"${escapeHtml(value.substring(0, length))}..."</summary>
                        <pre style="margin-top: 5px; padding: 5px; background: rgba(0,0,0,0.1); border-radius: 3px; white-space: pre-wrap; word-break: break-all;">${escapeHtml(value)}</pre>
                    </details>`;
        }
        return `"${escapeHtml(value)}"`;
    }
    if (typeof value === 'object') {
        // 三态结构 → 差异对比；其他对象 → JSON 展示
        if (value && (value.sync !== undefined || value['async-body'] !== undefined || value['async-alone'] !== undefined)) {
            return formatTristateObject(value, length, oldValue);
        }
        let json;
        try {
            json = JSON.stringify(value);
        } catch (e) {
            json = String(value);
        }
        if (json && json.length > length) {
            return `<details style="display: inline-block; cursor: pointer; max-width: 100%;">
                        <summary style="display: inline; white-space: nowrap; text-overflow: ellipsis; overflow: hidden;">${escapeHtml(json.substring(0, length))}...</summary>
                        <pre style="margin-top: 5px; padding: 5px; background: rgba(0,0,0,0.1); border-radius: 3px; white-space: pre-wrap; word-break: break-all;">${escapeHtml(json)}</pre>
                    </details>`;
        }
        return escapeHtml(json);
    }
    return escapeHtml(String(value));
}

function compareObjects(obj1, obj2, keysToIgnore = []) {
    const changes = [];
    const allKeys = new Set([...Object.keys(obj1 || {}), ...Object.keys(obj2 || {})]);

    for (const key of allKeys) {
        if (keysToIgnore.includes(key)) continue;

        const val1 = obj1 ? obj1[key] : undefined;
        const val2 = obj2 ? obj2[key] : undefined;

        // 对数组进行特殊处理，以显示具体差异
        if (Array.isArray(val1) || Array.isArray(val2)) {
            const arr1 = val1 || [];
            const arr2 = val2 || [];
            // promptGroupIds 顺序有意义（决定弹窗组顺序），需按顺序比较；其余数组按集合比较。
            // 复制后再排序：原地 sort 会改写 currentGenerators/配置里的数组顺序
            const same = key === 'promptGroupIds'
                ? JSON.stringify(arr1) === JSON.stringify(arr2)
                : JSON.stringify([...arr1].sort()) === JSON.stringify([...arr2].sort());
            if (!same) {
                const set1 = new Set(arr1);
                const set2 = new Set(arr2);
                const added = [...set2].filter(item => !set1.has(item));
                const removed = [...set1].filter(item => !set2.has(item));
                let details = [];
                if (added.length > 0) details.push(`${translate('ccore_msg_added')} "${added.join('", "')}"`);
                if (removed.length > 0) details.push(`${translate('ccore_msg_removed')} "${removed.join('", "')}"`);
                changes.push({ key, oldValue: arr1, newValue: arr2, details: details.join('; ') });
            }
        } else if (JSON.stringify(val1) !== JSON.stringify(val2)) {
            changes.push({
                key, oldValue: val1, newValue: val2,
            });
        }
    }
    return changes;
}

function compareVariables(vars1, vars2) {
    const changes = [];
    const map1 = new Map((vars1 || []).map(v => [v.name, v]));
    const map2 = new Map((vars2 || []).map(v => [v.name, v]));

    // Added variables
    (vars2 || []).filter(v => !map1.has(v.name)).forEach(v => {
        changes.push({
            isVariableChange: true,
            variableName: v.name,
            key: 'added', // Special key for new variable
            oldValue: '-',
            newValue: v.displayName || v.name
        });
    });

    // Deleted variables
    (vars1 || []).filter(v => !map2.has(v.name)).forEach(v => {
        changes.push({
            isVariableChange: true,
            variableName: v.name,
            key: 'deleted', // Special key for deleted variable
            oldValue: v.displayName || v.name,
            newValue: '-'
        });
    });

    // Modified variables
    (vars2 || []).filter(v => map1.has(v.name)).forEach(v2 => {
        const v1 = map1.get(v2.name);
        if (JSON.stringify(v1) !== JSON.stringify(v2)) {
            const propChanges = compareObjects(v1, v2, ['id']); // Ignore id changes for variables
            propChanges.forEach(pc => {
                changes.push({
                    isVariableChange: true,
                    variableName: v2.name,
                    key: pc.key,
                    oldValue: pc.oldValue,
                    newValue: pc.newValue,
                    details: pc.details,
                });
            });
        }
    });

    // Reordered variables: same set of names but different order
    const vNames1 = (vars1 || []).map(v => v.name);
    const vNames2 = (vars2 || []).map(v => v.name);
    const vSameSet = vNames1.length === vNames2.length && vNames1.every(n => vNames2.includes(n));
    if (vSameSet && JSON.stringify(vNames1) !== JSON.stringify(vNames2)) {
        for (let i = 0; i < vNames2.length; i++) {
            if (vNames1[i] !== vNames2[i]) {
                const v = (vars2 || []).find(v => v.name === vNames2[i]);
                const oldIndex = vNames1.indexOf(vNames2[i]);
                changes.push({
                    isVariableChange: true,
                    variableName: vNames2[i],
                    key: 'reordered',
                    oldValue: `#${oldIndex + 1}`,
                    newValue: `#${i + 1}`,
                });
            }
        }
    }

    return changes;
}

function compareModuleLists(list1, list2) {
    const keyOf = (m) => (m && m.id) ? String(m.id) : String(m?.name || '');
    const map1 = new Map((list1 || []).map(m => [keyOf(m), m]));
    const map2 = new Map((list2 || []).map(m => [keyOf(m), m]));
    const added = (list2 || []).filter(m => !map1.has(keyOf(m)));
    const deleted = (list1 || []).filter(m => !map2.has(keyOf(m)));
    const modified = [];
    const reordered = [];

    // 检测顺序变化：找出位置发生变化的模块（按稳定 id 或 name 对齐）
    const keys1 = (list1 || []).map(keyOf);
    const keys2 = (list2 || []).map(keyOf);
    const sameSet = keys1.length === keys2.length && keys1.every(k => keys2.includes(k));
    if (sameSet && JSON.stringify(keys1) !== JSON.stringify(keys2)) {
        for (let i = 0; i < keys2.length; i++) {
            if (keys1[i] !== keys2[i]) {
                const mod = map2.get(keys2[i]);
                const oldIndex = keys1.indexOf(keys2[i]);
                reordered.push({ name: mod?.name || keys2[i], displayName: mod?.displayName || mod?.name || keys2[i], oldIndex: oldIndex + 1, newIndex: i + 1 });
            }
        }
    }

    for (const [key, module2] of map2) {
        if (map1.has(key)) {
            const module1 = map1.get(key);
            if (JSON.stringify(module1) !== JSON.stringify(module2)) {
                const moduleChanges = compareObjects(module1, module2, ['variables', 'id']);

                const varChanges = compareVariables(module1.variables || [], module2.variables || []);
                moduleChanges.push(...varChanges);

                if (moduleChanges.length > 0) {
                    modified.push({ module: module2, changes: moduleChanges });
                }
            }
        }
    }

    return { added, deleted, modified, reordered };
}

/** asyncConfig / asyncModule 字段 → locale key */
const asyncKeyToI18n = {
    'enabled': 'ccore_settings_async_enabled',
    'snapshotInterval': 'ccore_settings_snapshot_interval',
    'generationMode': 'ccore_settings_generation_mode',
    'useIndependentApi': 'ccore_settings_use_independent_api',
    'rawSystemPrompt': 'ccore_settings_raw_system_prompt',
    'rawUserPromptTemplate': 'ccore_settings_raw_user_prompt',
    'showDebug': 'ccore_settings_show_debug',
    'pushUserMessageAsLast': 'ccore_settings_push_user_message_as_last',
    'askPromptBeforeGenerate': 'ccore_settings_ask_prompt_before_generate',
    'autoGenerateOnMessageEnd': 'ccore_settings_auto_generate_on_message_end',
    'autoGenerateTrigger': 'ccore_settings_auto_generate_trigger',
    'presetName': 'ccore_settings_generation_preset',
    'scopes': '任务按项覆写',
    'promptGroups': 'ccore_async_prompt_groups_title',
    'promptGroupIds': 'ccore_promptlib_enabled_groups',
    'defaultPromptId': 'ccore_promptlib_default_prompt',
    'followGlobal': 'ccore_async_follow_global',
    'customApi': 'ccore_settings_custom_api_summary',
    'customApi.apiurl': 'ccore_settings_custom_api_url',
    'customApi.key': 'ccore_settings_custom_api_key',
    'customApi.model': 'ccore_settings_custom_api_model',
    'customApi.source': 'ccore_settings_custom_api_source',
    'customApi.temperature': 'ccore_settings_custom_api_temperature',
    'customApi.max_tokens': 'ccore_settings_custom_api_max_tokens',
};

/** 提示词组摘要（名称 + 默认标记） */
function formatPromptGroups(groups) {
    const arr = Array.isArray(groups) ? groups : [];
    if (arr.length === 0) return '(空)';
    return arr.map(g => `${g.name || '(未命名)'}${g.isDefault ? '★' : ''}`).join(', ');
}

/** 提示词库组 id 列表 → 组名列表（用于变更摘要可读展示） */
function formatPromptGroupIds(ids) {
    const arr = Array.isArray(ids) ? ids : [];
    if (arr.length === 0) return '(空)';
    return arr.map(id => promptStore.getPromptGroupById?.(id)?.name || id).join(', ');
}

/**
 * 比较 asyncConfig / asyncModule 的差异。
 * asyncModule.enabled 并入；customApi 子字段展开；其余标量字段逐一对比。
 * @param {Object} originalAsyncConfig
 * @param {Object} currentAsyncConfig
 * @param {Object} originalAsyncModule
 * @param {Object} currentAsyncModule
 * @returns {Array<{key:string, oldValue:*, newValue:*}>}
 */
function compareAsyncConfigs(originalAsyncConfig, currentAsyncConfig, originalAsyncModule, currentAsyncModule) {
    const changes = [];
    const oldEnabled = originalAsyncModule ? !!(originalAsyncModule.enabled) : !!originalAsyncConfig?.enabled;
    const newEnabled = currentAsyncModule ? !!(currentAsyncModule.enabled) : !!currentAsyncConfig?.enabled;
    if (oldEnabled !== newEnabled) {
        changes.push({ key: 'enabled', oldValue: oldEnabled, newValue: newEnabled });
    }
    const orig = originalAsyncConfig || {};
    const curr = currentAsyncConfig || {};

    // customApi 子字段展开
    const ca1 = (orig.customApi && typeof orig.customApi === 'object') ? orig.customApi : {};
    const ca2 = (curr.customApi && typeof curr.customApi === 'object') ? curr.customApi : {};
    const caKeys = new Set([...Object.keys(ca1), ...Object.keys(ca2)]);
    for (const k of caKeys) {
        if (JSON.stringify(ca1[k]) !== JSON.stringify(ca2[k])) {
            changes.push({ key: `customApi.${k}`, oldValue: ca1[k], newValue: ca2[k] });
        }
    }

    // 其余标量字段（含 promptGroups）
    const scalarKeys = [
        'snapshotInterval', 'generationMode', 'useIndependentApi',
        'rawSystemPrompt', 'rawUserPromptTemplate', 'showDebug',
        'pushUserMessageAsLast', 'askPromptBeforeGenerate',
        'autoGenerateOnMessageEnd', 'autoGenerateTrigger', 'presetName', 'followGlobal',
        'promptGroupIds', 'scopes',
    ];
    for (const key of scalarKeys) {
        if (JSON.stringify(orig[key]) !== JSON.stringify(curr[key])) {
            changes.push({ key, oldValue: orig[key], newValue: curr[key] });
        }
    }
    return changes;
}

const variableKeyToI18nKey = {
    'name': 'label_var_name',
    'displayName': 'label_var_display_name',
    'description': 'label_var_description',
    'usagePrompt': 'label_var_usage_prompt',
    'enabled': 'label_var_enabled',
    'isIdentifier': 'label_var_identifier',
    'isBackupIdentifier': 'label_var_backup_identifier',
    'isHideCondition': 'label_var_hide_condition',
    'hideConditionValues': 'label_var_hide_values',
    'isNormalize': 'label_var_normalize',
    'customStyles': 'label_var_custom_styles',
    'keepFull': 'label_var_keep_full',
    'compatibleVariableNames': 'label_compatible_variables'
};

function getVariablePropertyLabel(key) {
    return translate(`ccore_${variableKeyToI18nKey[key] || key}`);
}


const moduleKeyToI18nKey = {
    'displayName': 'label_display_name',
    'enabled': 'label_enabled',
    'outputPosition': 'label_output_pos',
    'outputMode': 'label_output_mode',
    'rangeMode': 'label_range_mode',
    'retainLayers': 'label_retain_layers',
    'retainMode': 'label_retain_mode',
    'retainCount': 'label_retain_count',
    'retainGroupBy': 'label_retain_group_by',
    'retainLayerBasis': 'label_retain_layer_basis',
    'sortPriority': 'label_sort_priority',
    'timeReferenceStandard': 'label_time_ref',
    'summaryMode': 'label_summary_mode',
    'isExternalDisplay': 'label_external',
    'compatibleModuleNames': 'label_compatible_modules',
    'timingPrompt': 'label_prompt_timing',
    'prompt': 'label_prompt_gen',
    'contentPrompt': 'label_prompt_usage',
    'positionPrompt': 'label_prompt_position',
    'containerStyles': 'label_styles_container',
    'externalStyles': 'label_styles_external',
    'customStyles': 'label_styles_custom',
    'itemMin': 'label_item_min',
    'itemMax': 'label_item_max',
};
const moduleKeyLabelsZh = {
    archived: '归档状态',
    promptOrder: '提示词顺序',
    displayOrder: '样式显示顺序',
    builtinKey: '内置标识',
};
function getModulePropertyLabel(key) {
    if (Object.prototype.hasOwnProperty.call(moduleKeyLabelsZh, key)) {
        return moduleKeyLabelsZh[key];
    }
    return translate(`ccore_${moduleKeyToI18nKey[key] || key}`);
}

/* ================= 宏注入配置（module_config.inject）变更摘要 ================= */

/** 宏注入条目 → 展示名 locale key */
const injectEntryI18n = {
    prompt: 'ccore_macro_inject_prompt',
    order: 'ccore_macro_inject_order',
    guide: 'ccore_macro_inject_guide',
    data: 'ccore_macro_inject_data',
    perFloor: 'ccore_macro_inject_per_floor',
};

/** 宏注入字段 → 展示名 locale key */
const injectFieldI18n = {
    enabled: 'ccore_macro_inject_enabled',
    position: 'ccore_macro_inject_position',
    depth: 'ccore_macro_inject_depth',
    role: 'ccore_macro_inject_role',
    order: 'ccore_macro_inject_order_label',
    scan: 'ccore_macro_inject_scan',
};

/** 位置 / 角色枚举 → 展示名 locale key */
const injectPositionI18n = {
    0: 'ccore_macro_inject_pos_in_prompt',
    1: 'ccore_macro_inject_pos_in_chat',
    2: 'ccore_macro_inject_pos_before',
};
const injectRoleI18n = {
    0: 'ccore_macro_inject_role_system',
    1: 'ccore_macro_inject_role_user',
    2: 'ccore_macro_inject_role_assistant',
};

/**
 * 宏注入字段值 → 可读文本。
 * @param {string} field 字段名
 * @param {*} value 值
 * @returns {string}
 */
function formatInjectValue(field, value) {
    if (field === 'enabled' || field === 'scan') {
        return translate(value ? 'ccore_label_on' : 'ccore_label_off');
    }
    if (field === 'position') return translate(injectPositionI18n[value]) || String(value);
    if (field === 'role') return translate(injectRoleI18n[value]) || String(value);
    return String(value);
}

/**
 * 对比宏注入配置：总开关 + 每条宏的各项参数。
 * @param {Object} original 保存前配置
 * @param {Object} current 当前草稿
 * @returns {Array<{label:string, oldValue:string, newValue:string}>}
 */
function compareInjectConfigs(original, current) {
    const changes = [];
    const oldMode = original?.injectMode || 'extension';
    const newMode = current?.injectMode || 'extension';
    if (oldMode !== newMode) {
        const label = translate('ccore_macro_inject_switch');
        changes.push({
            label,
            oldValue: translate(oldMode === 'extension' ? 'ccore_macro_inject_switch_auto' : 'ccore_macro_inject_switch_worldbook'),
            newValue: translate(newMode === 'extension' ? 'ccore_macro_inject_switch_auto' : 'ccore_macro_inject_switch_worldbook'),
        });
    }

    const oldEntries = original?.entries || {};
    const newEntries = current?.entries || {};
    for (const key of Object.keys(newEntries)) {
        const before = oldEntries[key] || {};
        const after = newEntries[key] || {};
        for (const field of Object.keys(injectFieldI18n)) {
            const oldValue = before[field];
            const newValue = after[field];
            if (oldValue === newValue) continue;
            changes.push({
                label: `${translate(injectEntryI18n[key] || key)} / ${translate(injectFieldI18n[field])}`,
                oldValue: formatInjectValue(field, oldValue),
                newValue: formatInjectValue(field, newValue),
            });
        }
    }
    return changes;
}

/**
 * Compares original and current configurations to generate a summary of changes.
 * @param {Array} originalModules
 * @param {Array} currentModules
 * @param {Object} originalSettings
 * @param {Object} currentSettings
 * @param {Object} [originalAsyncConfig]
 * @param {Object} [currentAsyncConfig]
 * @param {Object} [originalAsyncModule]
 * @param {Object} [currentAsyncModule]
 * @param {Object} [originalGlobalAsyncConfig]
 * @param {Object} [currentGlobalAsyncConfig]
 * @param {Object} [originalInject]
 * @param {Object} [currentInject]
 * @returns {{html: string, hasChanges: boolean}}
 */
export function generateChangesSummary(originalModules, currentModules, originalSettings, currentSettings, originalAsyncConfig, currentAsyncConfig, originalAsyncModule, currentAsyncModule, originalGlobalAsyncConfig, currentGlobalAsyncConfig, originalInject, currentInject) {
    let html = '';
    let hasChanges = false;

    // 1. Compare Global Settings
    const settingsChanges = compareObjects(originalSettings, currentSettings);
    if (settingsChanges.length > 0) {
        hasChanges = true;
        html += `<h4>${translate('ccore_title_global_changes')}</h4><ul>`;
        settingsChanges.forEach(change => {
            const label = translate(`ccore_label_global_${change.key.replace(/([A-Z])/g, '_$1').toLowerCase()}`) || change.key;
            const oldValueFormatted = formatChangeValue(change.oldValue, 50, change.newValue);
            const newValueFormatted = formatChangeValue(change.newValue, 50, change.oldValue);
            html += `<li><strong>${escapeHtml(label)}</strong>: <span class="change-old">${oldValueFormatted}</span> → <span class="change-new">${newValueFormatted}</span>`;
            if (change.details) {
                html += `<div class="change-details" style="font-size: 0.9em; color: #888; margin-left: 1em; margin-top: 2px;">${escapeHtml(change.details)}</div>`;
            }
            html += '</li>';
        });
        html += '</ul>';
    }

    // 2. Compare Modules
    const moduleChanges = compareModuleLists(originalModules, currentModules);
    if (moduleChanges.added.length > 0 || moduleChanges.deleted.length > 0 || moduleChanges.modified.length > 0 || moduleChanges.reordered.length > 0) {
        hasChanges = true;
        html += `<h4>${translate('ccore_title_module_changes')}</h4>`;

        if (moduleChanges.reordered.length > 0) {
            html += `<h5>${translate('ccore_title_reordered_modules')}</h5><ul>`;
            moduleChanges.reordered.forEach(item => {
                html += `<li><strong>${escapeHtml(item.displayName)}</strong>: #${item.oldIndex} → #${item.newIndex}</li>`;
            });
            html += '</ul>';
        }

        if (moduleChanges.added.length > 0) {
            html += `<h5>${translate('ccore_title_added_modules')}</h5><ul>`;
            moduleChanges.added.forEach(mod => {
                html += `<li><span class="change-new">${escapeHtml(mod.displayName || mod.name)}</span></li>`;
            });
            html += '</ul>';
        }

        if (moduleChanges.deleted.length > 0) {
            html += `<h5>${translate('ccore_title_deleted_modules')}</h5><ul>`;
            moduleChanges.deleted.forEach(mod => {
                html += `<li><span class="change-deleted">${escapeHtml(mod.displayName || mod.name)}</span></li>`;
            });
            html += '</ul>';
        }

        if (moduleChanges.modified.length > 0) {
            html += `<h5>${translate('ccore_title_modified_modules')}</h5>`;
            moduleChanges.modified.forEach(modChange => {
                html += `<details><summary>${escapeHtml(modChange.module.displayName || modChange.module.name)}</summary><ul>`;
                modChange.changes.forEach(change => {
                    let label;
                    if (change.isVariableChange) {
                        if (change.key === 'added') {
                            label = `${translate('ccore_label_var_added')}: ${change.variableName}`;
                        } else if (change.key === 'deleted') {
                            label = `${translate('ccore_label_var_deleted')}: ${change.variableName}`;
                        } else if (change.key === 'reordered') {
                            label = `${translate('ccore_label_var_reordered')}: ${change.variableName}`;
                        } else {
                            const varPropLabel = getVariablePropertyLabel(change.key);
                            label = `${translate('ccore_label_variable')} ${change.variableName} / ${varPropLabel}`;
                        }
                    } else {
                        label = getModulePropertyLabel(change.key);
                    }
                    const oldValueFormatted = formatChangeValue(change.oldValue);
                    const newValueFormatted = formatChangeValue(change.newValue);
                    html += `<li><strong>${escapeHtml(label)}</strong>: <span class="change-old">${oldValueFormatted}</span> → <span class="change-new">${newValueFormatted}</span>`;
                    if (change.details) {
                        html += `<div class="change-details" style="font-size: 0.9em; color: #888; margin-left: 1em; margin-top: 2px;">${escapeHtml(change.details)}</div>`;
                    }
                    html += '</li>';
                });
                html += '</ul></details>';
            });
        }
    }

    // 3. Compare Global Async Config（顶层 async_config）
    const globalAsyncChanges = compareAsyncConfigs(originalGlobalAsyncConfig, currentGlobalAsyncConfig, null, null);
    if (globalAsyncChanges.length > 0) {
        hasChanges = true;
        html += `<h4>${translate('ccore_title_global_async_changes')}</h4><ul>`;
        globalAsyncChanges.forEach(change => {
            if (change.key === 'scopes') {
                const keys1 = Object.keys(change.oldValue && typeof change.oldValue === 'object' ? change.oldValue : {});
                const keys2 = Object.keys(change.newValue && typeof change.newValue === 'object' ? change.newValue : {});
                const oStr = keys1.length ? escapeHtml(keys1.join(', ')) : '(无覆写)';
                const nStr = keys2.length ? escapeHtml(keys2.join(', ')) : '(无覆写)';
                html += `<li><strong>任务按项覆写</strong>: <span class="change-old">${oStr}</span> → <span class="change-new">${nStr}</span></li>`;
                return;
            }
            const label = translate(asyncKeyToI18n[change.key]) || change.key;
            const oldValueFormatted = change.key === 'promptGroups'
                ? escapeHtml(formatPromptGroups(change.oldValue))
                : formatChangeValue(change.oldValue, 50, change.newValue);
            const newValueFormatted = change.key === 'promptGroups'
                ? escapeHtml(formatPromptGroups(change.newValue))
                : formatChangeValue(change.newValue, 50, change.oldValue);
            html += `<li><strong>${escapeHtml(label)}</strong>: <span class="change-old">${oldValueFormatted}</span> → <span class="change-new">${newValueFormatted}</span></li>`;
        });
        html += '</ul>';
    }

    // 4. Compare Module Async Config（module_config.async）
    const asyncChanges = compareAsyncConfigs(originalAsyncConfig, currentAsyncConfig, originalAsyncModule, currentAsyncModule);
    if (asyncChanges.length > 0) {
        hasChanges = true;
        html += `<h4>${translate('ccore_title_async_changes')}</h4><ul>`;
        asyncChanges.forEach(change => {
            const label = translate(asyncKeyToI18n[change.key]) || change.key;
            let oldValueFormatted;
            let newValueFormatted;
            if (change.key === 'promptGroups') {
                oldValueFormatted = escapeHtml(formatPromptGroups(change.oldValue));
                newValueFormatted = escapeHtml(formatPromptGroups(change.newValue));
            } else if (change.key === 'promptGroupIds') {
                oldValueFormatted = escapeHtml(formatPromptGroupIds(change.oldValue));
                newValueFormatted = escapeHtml(formatPromptGroupIds(change.newValue));
            } else if (change.key === 'customApi.key') {
                // API Key 打码
                oldValueFormatted = change.oldValue ? '****' : '(空)';
                newValueFormatted = change.newValue ? '****' : '(空)';
            } else {
                oldValueFormatted = formatChangeValue(change.oldValue, 50, change.newValue);
                newValueFormatted = formatChangeValue(change.newValue, 50, change.oldValue);
            }
            html += `<li><strong>${escapeHtml(label)}</strong>: <span class="change-old">${oldValueFormatted}</span> → <span class="change-new">${newValueFormatted}</span></li>`;
        });
        html += '</ul>';
    }

    // 5. Compare Macro Inject Config（module_config.inject）
    const injectChanges = compareInjectConfigs(originalInject, currentInject);
    if (injectChanges.length > 0) {
        hasChanges = true;
        html += `<h4>${translate('ccore_title_inject_changes')}</h4><ul>`;
        injectChanges.forEach(change => {
            html += `<li><strong>${escapeHtml(change.label)}</strong>: <span class="change-old">${escapeHtml(change.oldValue)}</span> → <span class="change-new">${escapeHtml(change.newValue)}</span></li>`;
        });
        html += '</ul>';
    }

    if (!hasChanges) {
        html = `<p>${translate('ccore_msg_no_changes')}</p>`;
    }

    return { html, hasChanges };
}

/* ================= 生成内容（generator）变更摘要 ================= */

/** 生成内容字段 → 展示用 locale key */
const generatorKeyToI18nKey = {
    'name': 'ccore_gen_label_name',
    'displayName': 'ccore_label_display_name',
    'promptMode': 'ccore_gen_label_prompt_mode',
    'activePromptId': 'ccore_gen_label_active_prompt',
    'promptGroupIds': 'ccore_promptlib_enabled_groups',
    'promptIds': 'ccore_promptlib_prompt_subset',
    'fixedPromptId': 'ccore_promptlib_fixed_prompt',
    'presetName': 'ccore_settings_generation_preset',
    'scopes': '任务按项覆写',
    'enabled': 'ccore_label_enabled',
    'prompts': 'ccore_gen_title_prompts',
    'prefixPrompt': 'ccore_gen_label_prefix_prompt',
    'suffixPrompt': 'ccore_gen_label_suffix_prompt',
    'async': 'ccore_gen_label_async',
    'customStyles': 'ccore_gen_label_custom_styles',
    'multiContainerStyles': 'ccore_gen_label_multi_styles',
    'filters': 'ccore_gen_title_filters',
};

function getGeneratorPropertyLabel(key) {
    return translate(generatorKeyToI18nKey[key] || `ccore_gen_label_${key}`) || key;
}

/**
 * 提示词展示名（无 label 时用占位文案）。
 * @param {Object} p
 * @returns {string}
 */
function promptDisplay(p) {
    return p?.label || translate('ccore_gen_prompt_untitled');
}

/**
 * 标签增删描述：`+新增 -移除`（顺序无关）。
 * @param {string[]} oldTags
 * @param {string[]} newTags
 * @returns {string}
 */
function describeTagDiff(oldTags, newTags) {
    const s1 = new Set(oldTags || []);
    const s2 = new Set(newTags || []);
    const added = [...s2].filter(t => !s1.has(t));
    const removed = [...s1].filter(t => !s2.has(t));
    const parts = [];
    if (added.length > 0) parts.push(`+${added.join(' +')}`);
    if (removed.length > 0) parts.push(`-${removed.join(' -')}`);
    return parts.join(' ');
}

/**
 * 描述单条提示词内部字段差异：标题 / 正文长度 / 标签。
 * @param {Object} o 旧提示词
 * @param {Object} n 新提示词
 * @returns {string} 人类可读差异（空串 = 无字段级差异，如仅 id 变化）
 */
function describePromptDiff(o, n) {
    const parts = [];
    if ((o?.label || '') !== (n?.label || '')) {
        parts.push(`${translate('ccore_gen_prompt_field_label')} "${o?.label || ''}"→"${n?.label || ''}"`);
    }
    if ((o?.source || '') !== (n?.source || '')) {
        parts.push(`${translate('ccore_gen_prompt_field_source')} "${o?.source || ''}"→"${n?.source || ''}"`);
    }
    if ((o?.sourceUrl || '') !== (n?.sourceUrl || '')) {
        parts.push(`${translate('ccore_gen_prompt_field_source_url')} "${o?.sourceUrl || ''}"→"${n?.sourceUrl || ''}"`);
    }
    const oc = String(o?.content || '');
    const nc = String(n?.content || '');
    if (oc !== nc) {
        parts.push(`${translate('ccore_gen_prompt_field_content')} ${oc.length}→${nc.length}`);
    }
    const tagDiff = describeTagDiff(o?.tags, n?.tags);
    if (tagDiff) {
        parts.push(`${translate('ccore_gen_prompt_field_tags')} ${tagDiff}`);
    }
    const normMode = p => p?.floorMode === 'latest' ? 'latest' : (p?.floorMode === 'range' ? 'range' : 'current');
    const modeLabel = v => translate(v === 'latest' ? 'ccore_gen_prompt_floor_latest'
        : v === 'range' ? 'ccore_gen_prompt_floor_range' : 'ccore_gen_prompt_floor_current');
    const ofm = normMode(o);
    const nfm = normMode(n);
    const fmtRange = p => {
        const base = `${p?.floorRange?.startBase === 'target' ? 'target' : 'first'}-${p?.floorRange?.endBase === 'target' ? 'target' : 'latest'}`;
        const baseText = base === 'first-latest' ? ''
            : `（${translate(base === 'first-target' ? 'ccore_gen_prompt_floor_base_first_target'
                : base === 'target-latest' ? 'ccore_gen_prompt_floor_base_target_latest'
                    : 'ccore_gen_prompt_floor_base_target_target')}）`;
        return `${p?.floorRange?.start ?? 0}%–${p?.floorRange?.end ?? 100}%${baseText}`;
    };
    if (ofm !== nfm) {
        parts.push(`${translate('ccore_gen_prompt_floor_mode')} ${modeLabel(ofm)}→${modeLabel(nfm)}`);
    } else if (ofm === 'range' && fmtRange(o) !== fmtRange(n)) {
        parts.push(`${translate('ccore_gen_prompt_floor_mode')} ${translate('ccore_gen_prompt_floor_range')} ${fmtRange(o)}→${fmtRange(n)}`);
    }
    return parts.join('；');
}

/**
 * 按 id 列出「当前条目」的提示词名，用于把 activePromptId 的 id 变化翻译成标题变化。
 * @param {Object} gen
 * @param {string} id
 * @returns {string}
 */
function promptLabelById(gen, id) {
    if (!id) return '(空)';
    const p = (gen?.prompts || []).find(x => x.id === id);
    return p ? promptDisplay(p) : id;
}

/**
 * 汇总提示词列表的差异（按 id 对齐，没有 id 的旧数据退回 label）。
 * 每条提示词给出字段级差异：标题 / 正文长度 / 标签增删，以及整体顺序变化。
 * @param {Array} p1 旧提示词
 * @param {Array} p2 新提示词
 * @returns {string} 差异描述（可为空串）
 */
function summarizePromptChanges(p1, p2) {
    const a1 = p1 || [];
    const a2 = p2 || [];
    const key = (p, i) => p?.id || p?.label || `#${i + 1}`;
    const map1 = new Map(a1.map((p, i) => [key(p, i), p]));
    const map2 = new Map(a2.map((p, i) => [key(p, i), p]));
    const lines = [];

    [...map2.entries()].filter(([k]) => !map1.has(k)).forEach(([, p]) => {
        lines.push(`${translate('ccore_msg_added')} "${promptDisplay(p)}"`);
    });
    [...map1.entries()].filter(([k]) => !map2.has(k)).forEach(([, p]) => {
        lines.push(`${translate('ccore_msg_removed')} "${promptDisplay(p)}"`);
    });
    [...map2.entries()].filter(([k]) => map1.has(k)).forEach(([k, n]) => {
        const o = map1.get(k);
        if (JSON.stringify(o) !== JSON.stringify(n)) {
            const diff = describePromptDiff(o, n);
            lines.push(`${translate('ccore_gen_msg_prompt_changed')} "${promptDisplay(n)}"${diff ? `（${diff}）` : ''}`);
        }
    });

    // 顺序变化：同一批提示词但位置变了（extract/all 模式有影响）
    const k1 = a1.map((p, i) => key(p, i));
    const k2 = a2.map((p, i) => key(p, i));
    const sameSet = k1.length === k2.length && k1.every(k => k2.includes(k));
    if (sameSet && JSON.stringify(k1) !== JSON.stringify(k2)) {
        for (let i = 0; i < k2.length; i++) {
            if (k1[i] !== k2[i]) {
                lines.push(`${translate('ccore_gen_msg_prompt_reordered')} "${promptDisplay(map2.get(k2[i]))}": #${k1.indexOf(k2[i]) + 1} → #${i + 1}`);
            }
        }
    }

    return lines.join('；');
}

function compareGeneratorLists(list1, list2) {
    const map1 = new Map((list1 || []).map(g => [g.name, g]));
    const map2 = new Map((list2 || []).map(g => [g.name, g]));
    const added = (list2 || []).filter(g => !map1.has(g.name));
    const deleted = (list1 || []).filter(g => !map2.has(g.name));
    const modified = [];
    const reordered = [];

    const names1 = (list1 || []).map(g => g.name);
    const names2 = (list2 || []).map(g => g.name);
    const sameSet = names1.length === names2.length && names1.every(n => names2.includes(n));
    if (sameSet && JSON.stringify(names1) !== JSON.stringify(names2)) {
        for (let i = 0; i < names2.length; i++) {
            if (names1[i] !== names2[i]) {
                const g = (list2 || []).find(x => x.name === names2[i]);
                reordered.push({ name: names2[i], displayName: g?.displayName || names2[i], oldIndex: names1.indexOf(names2[i]) + 1, newIndex: i + 1 });
            }
        }
    }

    for (const [name, g2] of map2) {
        if (map1.has(name)) {
            const g1 = map1.get(name);
            if (JSON.stringify(g1) !== JSON.stringify(g2)) {
                // 提示词正文已迁入提示词库：生成内容只比较组选择/模式/前后置等自身字段
                const fieldChanges = compareObjects(g1, g2, [
                    'prompts', 'promptIds', 'fixedPromptId', 'activePromptId',
                ]);
                if (fieldChanges.length > 0) modified.push({ generator: g2, changes: fieldChanges });
            }
        }
    }

    return { added, deleted, modified, reordered };
}

/**
 * 生成内容变更摘要（供生成内容保存前确认展示）。
 * @param {Array} originalGenerators
 * @param {Array} currentGenerators
 * @returns {{html: string, hasChanges: boolean}}
 */
export function generateGeneratorChangesSummary(originalGenerators, currentGenerators) {
    const { added, deleted, modified, reordered } = compareGeneratorLists(originalGenerators, currentGenerators);
    let html = '';
    let hasChanges = false;

    if (reordered.length > 0) {
        hasChanges = true;
        html += `<h5>${translate('ccore_gen_changes_reordered')}</h5><ul>`;
        reordered.forEach(it => { html += `<li><strong>${escapeHtml(it.displayName)}</strong>: #${it.oldIndex} → #${it.newIndex}</li>`; });
        html += '</ul>';
    }

    if (added.length > 0) {
        hasChanges = true;
        html += `<h5>${translate('ccore_gen_changes_added')}</h5><ul>`;
        added.forEach(g => { html += `<li><span class="change-new">${escapeHtml(g.displayName || g.name)}</span></li>`; });
        html += '</ul>';
    }

    if (deleted.length > 0) {
        hasChanges = true;
        html += `<h5>${translate('ccore_gen_changes_deleted')}</h5><ul>`;
        deleted.forEach(g => { html += `<li><span class="change-deleted">${escapeHtml(g.displayName || g.name)}</span></li>`; });
        html += '</ul>';
    }

    if (modified.length > 0) {
        hasChanges = true;
        html += `<h5>${translate('ccore_gen_changes_modified')}</h5>`;
        modified.forEach(mc => {
            html += `<details><summary>${escapeHtml(mc.generator.displayName || mc.generator.name)}</summary><ul>`;
            mc.changes.forEach(change => {
                const label = getGeneratorPropertyLabel(change.key);
                const oldValueFormatted = change.key === 'promptGroupIds'
                    ? escapeHtml(formatPromptGroupIds(change.oldValue))
                    : formatChangeValue(change.oldValue);
                const newValueFormatted = change.key === 'promptGroupIds'
                    ? escapeHtml(formatPromptGroupIds(change.newValue))
                    : formatChangeValue(change.newValue);
                html += `<li><strong>${escapeHtml(label)}</strong>: <span class="change-old">${oldValueFormatted}</span> → <span class="change-new">${newValueFormatted}</span>`;
                if (change.details) {
                    html += `<div class="change-details" style="font-size: 0.9em; color: #888; margin-left: 1em; margin-top: 2px;">${escapeHtml(change.details)}</div>`;
                }
                html += '</li>';
            });
            html += '</ul></details>';
        });
    }

    return { html, hasChanges };
}

/* ================= 角色绑定 + 当前聊天数据（模块条目 / 角色宏）变更摘要 ================= */

/** 开关/状态文本 */
function bindingBoolText(v) {
    return v ? translate('ccore_label_on') : translate('ccore_label_off');
}

/** 覆盖值文本（非布尔 = 继承） */
function bindingOverrideText(v) {
    if (typeof v !== 'boolean') return translate('ccore_binding_value_inherit');
    return bindingBoolText(v);
}

/** 绑定节点展示名：角色名（角色级）/ 角色名 · 聊天名（聊天级） */
function bindingNodeLabel(b) {
    const name = (b.scope === 'chat' && b.chatFile) ? `${b.charName} · ${b.chatFile}` : (b.charName || '');
    return translate('ccore_binding_node_label')
        .replace('{name}', name)
        .replace('{scope}', translate(b.scope === 'chat' ? 'ccore_binding_scope_chat' : 'ccore_binding_scope_character'));
}

const boundVarFieldKeys = {
    enabled: 'ccore_binding_field_enabled',
    name: 'ccore_binding_field_name',
    value: 'ccore_binding_field_value',
    comment: 'ccore_binding_field_comment',
};

/** 绑定变量摘要文本（新增/删除时展示） */
function boundVarSummary(v) {
    const name = String(v?.name || '');
    const value = String(v?.value ?? '');
    const parts = [name || '(空)'];
    if (value) parts.push(`= ${value.length > 30 ? `${value.slice(0, 30)}…` : value}`);
    if (v?.enabled === false) parts.push(`[${translate('ccore_label_off')}]`);
    return parts.join(' ');
}

/** 比较一个节点内的模块覆盖（模块开关 + 变量覆盖） */
function compareBindingModuleOverrides(oldMods, newMods) {
    const changes = [];
    const mapOld = new Map((oldMods || []).map(m => [m.name, m]));
    const mapNew = new Map((newMods || []).map(m => [m.name, m]));
    const names = [...new Set([...mapOld.keys(), ...mapNew.keys()])].sort();
    for (const name of names) {
        const o = mapOld.get(name);
        const n = mapNew.get(name);
        const a = o ? o.moduleOverride : undefined;
        const b = n ? n.moduleOverride : undefined;
        if (a !== b) {
            changes.push({
                label: `${translate('ccore_binding_section_modules')} ${name} / ${translate('ccore_binding_field_module_state')}`,
                oldHtml: escapeHtml(bindingOverrideText(a)),
                newHtml: escapeHtml(bindingOverrideText(b)),
            });
        }
        const vo1 = o?.variableOverrides || {};
        const vo2 = n?.variableOverrides || {};
        const varNames = [...new Set([...Object.keys(vo1), ...Object.keys(vo2)])].sort();
        for (const vn of varNames) {
            if (vo1[vn] !== vo2[vn]) {
                changes.push({
                    label: `${translate('ccore_binding_section_modules')} ${name} / ${translate('ccore_binding_field_var_override')} ${vn}`,
                    oldHtml: escapeHtml(bindingOverrideText(vo1[vn])),
                    newHtml: escapeHtml(bindingOverrideText(vo2[vn])),
                });
            }
        }
    }
    return changes;
}

/** 比较一个节点内的变量绑定数组（按「名字+同名序号」对齐，改名视为删+增） */
function compareBoundVariables(oldVars, newVars) {
    const changes = [];
    const buildMap = (list) => {
        const counts = {};
        const map = new Map();
        (list || []).forEach(v => {
            const name = String(v?.name || '');
            counts[name] = (counts[name] || 0) + 1;
            map.set(`${name}#${counts[name]}`, v);
        });
        return map;
    };
    const mapOld = buildMap(oldVars);
    const mapNew = buildMap(newVars);
    for (const [key, nv] of mapNew) {
        if (mapOld.has(key)) continue;
        const name = String(nv?.name || '');
        changes.push({
            label: `${translate('ccore_label_var_added')}: ${name}`,
            oldHtml: '-',
            newHtml: escapeHtml(boundVarSummary(nv)),
        });
    }
    for (const [key, ov] of mapOld) {
        if (mapNew.has(key)) continue;
        const name = String(ov?.name || '');
        changes.push({
            label: `${translate('ccore_label_var_deleted')}: ${name}`,
            oldHtml: escapeHtml(boundVarSummary(ov)),
            newHtml: '-',
        });
    }
    for (const [key, nv] of mapNew) {
        if (!mapOld.has(key)) continue;
        const ov = mapOld.get(key);
        if (JSON.stringify(ov) === JSON.stringify(nv)) continue;
        const name = String(nv?.name || '');
        for (const field of ['enabled', 'name', 'value', 'comment']) {
            const a = ov?.[field];
            const b = nv?.[field];
            if (a === b) continue;
            const label = `${translate('ccore_label_variable')} ${name} / ${translate(boundVarFieldKeys[field])}`;
            if (field === 'enabled') {
                changes.push({
                    label,
                    oldHtml: escapeHtml(bindingBoolText(a !== false)),
                    newHtml: escapeHtml(bindingBoolText(b !== false)),
                });
            } else {
                changes.push({
                    label,
                    oldHtml: formatChangeValue(a == null ? '' : String(a)),
                    newHtml: formatChangeValue(b == null ? '' : String(b)),
                });
            }
        }
    }
    return changes;
}

/** 比较绑定列表（新增/删除节点 + 修改节点） */
function compareBindings(oldList, newList) {
    const keyOf = (b) => `${b.scope}|${b.charName}|${b.chatFile ?? ''}`;
    const mapOld = new Map((oldList || []).map(b => [keyOf(b), b]));
    const mapNew = new Map((newList || []).map(b => [keyOf(b), b]));
    const added = [];
    const deleted = [];
    const modified = [];
    for (const [k, n] of mapNew) if (!mapOld.has(k)) added.push(n);
    for (const [k, o] of mapOld) if (!mapNew.has(k)) deleted.push(o);
    for (const [k, n] of mapNew) {
        if (!mapOld.has(k)) continue;
        const o = mapOld.get(k);
        const changes = [
            ...compareBindingModuleOverrides(o.modules, n.modules),
            ...compareBoundVariables(o.variables, n.variables),
        ];
        if (changes.length > 0) modified.push({ node: n, changes });
    }
    return { added, deleted, modified };
}

/** 条目展示名（无名时用 #序号） */
function entryDisplayName(e, idx) {
    const name = String(e?.name || '').trim();
    return name || `#${idx + 1}`;
}

/** 比较聊天级模块条目配置（总开关 + 条目增删改） */
function compareChatEntries(oldCfg, newCfg) {
    const oldEntries = Array.isArray(oldCfg?.entries) ? oldCfg.entries : [];
    const newEntries = Array.isArray(newCfg?.entries) ? newCfg.entries : [];
    const mapOld = new Map(oldEntries.map(e => [e.id, e]));
    const mapNew = new Map(newEntries.map(e => [e.id, e]));
    const fieldChanges = [];
    const added = [];
    const deleted = [];
    const modified = [];

    const oldEnabled = oldCfg?.enabled !== false;
    const newEnabled = newCfg?.enabled !== false;
    if (oldEnabled !== newEnabled) {
        fieldChanges.push({
            label: translate('ccore_chat_entries_enable'),
            oldHtml: escapeHtml(bindingBoolText(oldEnabled)),
            newHtml: escapeHtml(bindingBoolText(newEnabled)),
        });
    }
    newEntries.forEach((e, i) => { if (!mapOld.has(e.id)) added.push({ name: entryDisplayName(e, i) }); });
    oldEntries.forEach((e, i) => { if (!mapNew.has(e.id)) deleted.push({ name: entryDisplayName(e, i) }); });
    newEntries.forEach((e, i) => {
        const o = mapOld.get(e.id);
        if (!o) return;
        const changes = [];
        if (String(o.name || '') !== String(e.name || '')) {
            changes.push({
                label: translate('ccore_chat_entries_name_ph'),
                oldHtml: formatChangeValue(String(o.name || '')),
                newHtml: formatChangeValue(String(e.name || '')),
            });
        }
        if (Number(o.messageIndex ?? 0) !== Number(e.messageIndex ?? 0)) {
            changes.push({
                label: translate('ccore_chat_entries_floor_title'),
                oldHtml: escapeHtml(String(o.messageIndex ?? 0)),
                newHtml: escapeHtml(String(e.messageIndex ?? 0)),
            });
        }
        const oe = o.enabled !== false;
        const ne = e.enabled !== false;
        if (oe !== ne) {
            changes.push({
                label: translate('ccore_chat_entries_enable_one'),
                oldHtml: escapeHtml(bindingBoolText(oe)),
                newHtml: escapeHtml(bindingBoolText(ne)),
            });
        }
        const oc = String(o.content ?? '');
        const nc = String(e.content ?? '');
        if (oc !== nc) {
            changes.push({
                label: translate('ccore_chat_entries_content_ph'),
                oldHtml: formatChangeValue(oc),
                newHtml: formatChangeValue(nc),
            });
        }
        if (changes.length > 0) modified.push({ name: entryDisplayName(e, i), changes });
    });
    return { fieldChanges, added, deleted, modified };
}

/** 角色宏选项展示名（-1=原生，越界/空=占位） */
function macroOptionName(cfg, idx) {
    if (!Number.isInteger(idx)) return '-';
    if (idx < 0) return translate('ccore_char_macro_native');
    const text = (cfg?.options || [])[idx];
    if (text === undefined) return `#${idx + 1}`;
    const s = String(text).trim();
    if (!s) return translate('ccore_char_macro_empty_option');
    return s.length > 30 ? `${s.slice(0, 30)}…` : s;
}

/** 比较角色宏配置（选项文本 + 各场景生效项） */
function compareCharMacros(oldCfg, newCfg) {
    const changes = [];
    const oldOpts = Array.isArray(oldCfg?.options) ? oldCfg.options : [];
    const newOpts = Array.isArray(newCfg?.options) ? newCfg.options : [];
    const n = Math.max(oldOpts.length, newOpts.length);
    for (let i = 0; i < n; i++) {
        const o = oldOpts[i];
        const nv = newOpts[i];
        const label = translate('ccore_char_macro_option').replace('{n}', String(i + 1));
        if (o === undefined) {
            changes.push({ label, oldHtml: '-', newHtml: formatChangeValue(String(nv ?? '')) });
        } else if (nv === undefined) {
            changes.push({ label, oldHtml: formatChangeValue(String(o)), newHtml: '-' });
        } else if (o !== nv) {
            changes.push({ label, oldHtml: formatChangeValue(String(o)), newHtml: formatChangeValue(String(nv)) });
        }
    }
    const oldModules = oldCfg?.modulesActiveIndex ?? -1;
    const newModules = newCfg?.modulesActiveIndex ?? -1;
    if (oldModules !== newModules) {
        changes.push({
            label: translate('ccore_char_macro_active_modules'),
            oldHtml: escapeHtml(macroOptionName(oldCfg, oldModules)),
            newHtml: escapeHtml(macroOptionName(newCfg, newModules)),
        });
    }
    const mapOld = oldCfg?.activeByGenerator || {};
    const mapNew = newCfg?.activeByGenerator || {};
    const genNames = [...new Set([...Object.keys(mapOld), ...Object.keys(mapNew)])].sort();
    for (const name of genNames) {
        const a = mapOld[name];
        const b = mapNew[name];
        if (a === b) continue;
        changes.push({
            label: `${translate('ccore_char_macro_active_generator')} ${name}`,
            oldHtml: escapeHtml(macroOptionName(oldCfg, a)),
            newHtml: escapeHtml(macroOptionName(newCfg, b)),
        });
    }
    const oldShared = oldCfg?.activeIndex ?? -1;
    const newShared = newCfg?.activeIndex ?? -1;
    if (oldShared !== newShared) {
        changes.push({
            label: translate('ccore_char_macro_active_shared'),
            oldHtml: escapeHtml(macroOptionName(oldCfg, oldShared)),
            newHtml: escapeHtml(macroOptionName(newCfg, newShared)),
        });
    }
    return changes;
}

/** 字段变更列表渲染（oldHtml/newHtml 由调用方保证已转义） */
function renderBindingChangeItems(changes) {
    if (!changes.length) return '';
    let html = '<ul>';
    changes.forEach(ch => {
        html += `<li><strong>${escapeHtml(ch.label)}</strong>: <span class="change-old">${ch.oldHtml}</span> → <span class="change-new">${ch.newHtml}</span></li>`;
    });
    return html + '</ul>';
}

/** 名称列表渲染（新增/删除条目） */
function renderBindingNameList(names, cls) {
    if (!names.length) return '';
    return '<ul>' + names.map(n => `<li><span class="${cls}">${escapeHtml(n)}</span></li>`).join('') + '</ul>';
}

/**
 * 角色绑定页保存确认摘要：角色绑定（模块覆盖/变量绑定）+ 当前聊天模块条目 + 当前聊天角色宏。
 * @param {object} args
 * @returns {{html: string, hasChanges: boolean}}
 */
export function generateBindingChangesSummary({
    originalBindings = [],
    currentBindings = [],
    originalChatEntries = null,
    currentChatEntries = null,
    originalCharMacros = null,
    currentCharMacros = null,
    boundChatKey = '',
} = {}) {
    const parts = [];
    const chatName = (boundChatKey || '').split('::').slice(1).join('::');
    const chatLabelHtml = chatName
        ? `<div class="change-details" style="font-size: 0.9em; color: #888; margin-bottom: 4px;">${escapeHtml(translate('ccore_binding_changes_chat_label').replace('{chat}', chatName))}</div>`
        : '';

    // 1) 角色绑定
    const b = compareBindings(originalBindings, currentBindings);
    if (b.added.length || b.deleted.length || b.modified.length) {
        let html = `<h4>${translate('ccore_binding_changes_title')}</h4>`;
        if (b.added.length) {
            html += `<h5>${translate('ccore_binding_changes_nodes_added')}</h5>` + renderBindingNameList(b.added.map(bindingNodeLabel), 'change-new');
        }
        if (b.deleted.length) {
            html += `<h5>${translate('ccore_binding_changes_nodes_deleted')}</h5>` + renderBindingNameList(b.deleted.map(bindingNodeLabel), 'change-deleted');
        }
        if (b.modified.length) {
            html += `<h5>${translate('ccore_binding_changes_nodes_modified')}</h5>`;
            b.modified.forEach(item => {
                html += `<details><summary>${escapeHtml(bindingNodeLabel(item.node))}</summary>${renderBindingChangeItems(item.changes)}</details>`;
            });
        }
        parts.push(html);
    }

    // 2) 当前聊天模块条目
    const ce = compareChatEntries(originalChatEntries, currentChatEntries);
    if (ce.fieldChanges.length || ce.added.length || ce.deleted.length || ce.modified.length) {
        let html = `<h4>${translate('ccore_chat_entries_changes_title')}</h4>` + chatLabelHtml;
        html += renderBindingChangeItems(ce.fieldChanges);
        if (ce.added.length) html += `<h5>${translate('ccore_chat_entries_changes_added')}</h5>` + renderBindingNameList(ce.added.map(x => x.name), 'change-new');
        if (ce.deleted.length) html += `<h5>${translate('ccore_chat_entries_changes_deleted')}</h5>` + renderBindingNameList(ce.deleted.map(x => x.name), 'change-deleted');
        if (ce.modified.length) {
            html += `<h5>${translate('ccore_chat_entries_changes_modified')}</h5>`;
            ce.modified.forEach(item => {
                html += `<details><summary>${escapeHtml(item.name)}</summary>${renderBindingChangeItems(item.changes)}</details>`;
            });
        }
        parts.push(html);
    }

    // 3) 当前聊天角色宏
    const macroChanges = compareCharMacros(originalCharMacros, currentCharMacros);
    if (macroChanges.length) {
        let html = `<h4>${translate('ccore_char_macro_changes_title')}</h4>` + chatLabelHtml;
        html += renderBindingChangeItems(macroChanges);
        parts.push(html);
    }

    if (!parts.length) {
        return { html: `<p>${translate('ccore_msg_no_changes')}</p>`, hasChanges: false };
    }
    return { html: parts.join(''), hasChanges: true };
}
