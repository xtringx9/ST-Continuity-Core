// src/services/image/imageConfigDiff.js
// 零 ST 依赖的文生图配置变更摘要生成器（用于保存确认弹窗，对齐 ChangesSummary 风格）。

import { normalizeImageConfig } from '../../config/imageConfigTemplate.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * API Token 脱敏展示，不在确认弹窗中暴露完整密钥明文
 * @param {string} key
 * @returns {string}
 */
export function maskApiKey(key) {
    const trimmed = String(key ?? '').trim();
    if (!trimmed) return '(空)';
    if (trimmed.length <= 8) return `已设置 (长度 ${trimmed.length})`;
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-3)} (长度 ${trimmed.length})`;
}

function formatBool(val) {
    return val ? '开启' : '关闭';
}

function formatMode(mode) {
    if (mode === 'direct') return '浏览器直连 (direct)';
    if (mode === 'proxy') return '酒馆 CORS 代理 (proxy)';
    if (mode === 'st') return '酒馆内置接口 (st)';
    return String(mode || '');
}

function formatValueHtml(value, maxLen = 50) {
    const str = String(value ?? '');
    if (!str) return '"(空)"';
    if (str.length > maxLen) {
        return `<details style="display:inline-block;cursor:pointer;max-width:100%;">
            <summary style="display:inline;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;">"${escapeHtml(str.slice(0, maxLen))}..."</summary>
            <pre style="margin-top:5px;padding:5px;background:rgba(0,0,0,0.08);border-radius:3px;white-space:pre-wrap;word-break:break-all;">${escapeHtml(str)}</pre>
        </details>`;
    }
    return `"${escapeHtml(str)}"`;
}

function resolveLookupName(id, lookup) {
    if (!id) return '(无)';
    if (lookup instanceof Map && lookup.has(id)) return `${lookup.get(id)} (${id})`;
    if (lookup && typeof lookup === 'object' && !(lookup instanceof Map) && lookup[id]) {
        return `${lookup[id]} (${id})`;
    }
    return id;
}

function diffProfiles(oldProfiles = [], newProfiles = []) {
    const oldMap = new Map((oldProfiles || []).map(p => [p.id, p]));
    const newMap = new Map((newProfiles || []).map(p => [p.id, p]));
    const items = [];

    for (const [id, np] of newMap) {
        if (!oldMap.has(id)) {
            items.push({
                label: `新增档案「${np.name}」`,
                oldHtml: '-',
                newHtml: `${escapeHtml(formatMode(np.mode))} · ${escapeHtml(np.endpoint)}`,
                isSimpleAdd: true,
            });
            continue;
        }
        const op = oldMap.get(id);
        const diffs = [];
        if (op.name !== np.name) diffs.push(`名称: ${op.name} → ${np.name}`);
        if (op.mode !== np.mode) diffs.push(`模式: ${op.mode} → ${np.mode}`);
        if (op.endpoint !== np.endpoint) diffs.push(`地址: ${op.endpoint} → ${np.endpoint}`);
        if (op.apiKey !== np.apiKey) diffs.push(`Token: ${maskApiKey(op.apiKey)} → ${maskApiKey(np.apiKey)}`);
        if (diffs.length > 0) {
            items.push({
                label: `修改档案「${np.name}」`,
                oldHtml: escapeHtml(diffs.join('; ')),
                newHtml: '',
                isRawText: true,
            });
        }
    }

    for (const [id, op] of oldMap) {
        if (!newMap.has(id)) {
            items.push({
                label: '删除档案',
                oldHtml: escapeHtml(op.name || id),
                newHtml: '',
                isDeleted: true,
            });
        }
    }

    return items;
}

function formatPromptGroupIds(ids = [], lookup = null) {
    const list = Array.isArray(ids) ? ids : [];
    if (list.length === 0) return '(未选择)';
    return list.map(id => resolveLookupName(id, lookup)).join('、');
}

function formatModuleFilterMode(mode, selectedModules = []) {
    if (mode === 'none') return '不注入模块';
    if (mode === 'all') return '全部模块（跟随常规）';
    const mods = Array.isArray(selectedModules) ? selectedModules : [];
    return mods.length > 0 ? `仅指定模块（${mods.join('、')}）` : '仅指定模块（未选）';
}

/**
 * 生成文生图设置的变更摘要 HTML
 * @param {Object} originalConfig
 * @param {Object} draftConfig
 * @param {Object} [options]
 * @param {Map<string,string>|Object} [options.presetNameById]
 * @param {Map<string,string>|Object} [options.promptGroupNameById]
 * @param {Map<string,string>|Object} [options.promptNameById]
 * @returns {{ html: string, hasChanges: boolean, count: number }}
 */
export function generateImageConfigChangesSummary(originalConfig, draftConfig, options = {}) {
    const orig = normalizeImageConfig(originalConfig);
    const next = normalizeImageConfig(draftConfig);
    const { presetNameById, promptGroupNameById, promptNameById } = options;

    const sections = [];
    let count = 0;

    const pushField = (items, label, oldVal, newVal, formatter = v => formatValueHtml(v)) => {
        if (oldVal === newVal) return;
        count++;
        items.push(`<li><strong>${escapeHtml(label)}:</strong> <span class="change-old">${formatter(oldVal)}</span> → <span class="change-new">${formatter(newVal)}</span></li>`);
    };

    // 1. 基础设置
    const baseItems = [];
    pushField(baseItems, '启用文生图', orig.enabled, next.enabled, v => escapeHtml(formatBool(v)));
    pushField(baseItems, '生图后端', orig.provider, next.provider);
    if (baseItems.length > 0) sections.push({ title: '基础设置', items: baseItems });

    // 2. NAI 连接配置
    const connItems = [];
    pushField(connItems, '接入模式', orig.nai.mode, next.nai.mode, v => escapeHtml(formatMode(v)));
    pushField(connItems, '接口地址', orig.nai.endpoint, next.nai.endpoint);
    if (orig.nai.apiKey !== next.nai.apiKey) {
        count++;
        connItems.push(`<li><strong>API Token:</strong> <span class="change-old">${escapeHtml(maskApiKey(orig.nai.apiKey))}</span> → <span class="change-new">${escapeHtml(maskApiKey(next.nai.apiKey))}</span></li>`);
    }
    const profileDiffs = diffProfiles(orig.nai.profiles, next.nai.profiles);
    for (const pd of profileDiffs) {
        count++;
        if (pd.isDeleted) {
            connItems.push(`<li><strong class="change-deleted">${escapeHtml(pd.label)}:</strong> ${pd.oldHtml}</li>`);
        } else if (pd.isRawText) {
            connItems.push(`<li><strong>${escapeHtml(pd.label)}:</strong> ${pd.oldHtml}</li>`);
        } else {
            connItems.push(`<li><strong>${escapeHtml(pd.label)}:</strong> <span class="change-new">${pd.newHtml}</span></li>`);
        }
    }
    if (connItems.length > 0) sections.push({ title: 'NAI 连接配置', items: connItems });

    // 3. 默认生图参数
    const genItems = [];
    pushField(genItems, '模型', orig.nai.model, next.nai.model);
    pushField(genItems, '默认画幅', orig.nai.defaultSize, next.nai.defaultSize);
    pushField(genItems, '步数 (Steps)', orig.nai.steps, next.nai.steps, v => escapeHtml(String(v)));
    pushField(genItems, '引导系数 (CFG)', orig.nai.scale, next.nai.scale, v => escapeHtml(String(v)));
    pushField(genItems, '采样器', orig.nai.sampler, next.nai.sampler);
    pushField(genItems, '噪声调度', orig.nai.noiseSchedule, next.nai.noiseSchedule);
    pushField(
        genItems,
        '默认画风预设',
        orig.nai.defaultPresetId,
        next.nai.defaultPresetId,
        v => escapeHtml(resolveLookupName(v, presetNameById)),
    );
    if (genItems.length > 0) sections.push({ title: '默认生图参数', items: genItems });

    // 4. 规划提示词与上下文显示
    const dispItems = [];
    if (JSON.stringify(orig.prompt.promptGroupIds) !== JSON.stringify(next.prompt.promptGroupIds)) {
        count++;
        dispItems.push(`<li><strong>规划提示词组:</strong> <span class="change-old">${escapeHtml(formatPromptGroupIds(orig.prompt.promptGroupIds, promptGroupNameById))}</span> → <span class="change-new">${escapeHtml(formatPromptGroupIds(next.prompt.promptGroupIds, promptGroupNameById))}</span></li>`);
    }
    const formatPromptChoice = (id) => (id ? resolveLookupName(id, promptNameById) : '自动匹配');
    pushField(dispItems, '配图规划默认提示词', orig.prompt.planDefaultPromptId, next.prompt.planDefaultPromptId, v => escapeHtml(formatPromptChoice(v)));
    pushField(dispItems, '角色库默认提示词', orig.prompt.charAiPromptId, next.prompt.charAiPromptId, v => escapeHtml(formatPromptChoice(v)));
    pushField(dispItems, '服装库默认提示词', orig.prompt.outfitAiPromptId, next.prompt.outfitAiPromptId, v => escapeHtml(formatPromptChoice(v)));
    pushField(dispItems, '槽位修改默认提示词', orig.prompt.slotEditDefaultPromptId, next.prompt.slotEditDefaultPromptId, v => escapeHtml(formatPromptChoice(v)));
    pushField(
        dispItems,
        '注入正文楼层数',
        orig.prompt.recentFloors,
        next.prompt.recentFloors,
        v => escapeHtml(v === 0 ? '全部历史 (0)' : `最近 ${v} 层`),
    );
    const origModDesc = formatModuleFilterMode(orig.prompt.moduleFilterMode, orig.prompt.selectedModules);
    const nextModDesc = formatModuleFilterMode(next.prompt.moduleFilterMode, next.prompt.selectedModules);
    pushField(dispItems, '模块快照注入', origModDesc, nextModDesc, v => escapeHtml(v));
    pushField(dispItems, '规划期屏蔽模块写作规则', orig.prompt.suppressModulePrompt, next.prompt.suppressModulePrompt, v => escapeHtml(formatBool(v)));
    pushField(dispItems, '异步配置跟随全局', orig.async.followGlobal, next.async.followGlobal, v => escapeHtml(formatBool(v)));
    if (orig.async.presetName !== next.async.presetName) {
        count++;
        dispItems.push(`<li><strong>规划 ST 预设:</strong> <span class="change-old">${escapeHtml(orig.async.presetName || '(跟随当前/默认)')}</span> → <span class="change-new">${escapeHtml(next.async.presetName || '(跟随当前/默认)')}</span></li>`);
    }
    pushField(dispItems, '使用独立 API', orig.async.useIndependentApi, next.async.useIndependentApi, v => escapeHtml(formatBool(v)));
    pushField(dispItems, '生成前弹窗选择提示词', orig.async.askPromptBeforeGenerate, next.async.askPromptBeforeGenerate, v => escapeHtml(formatBool(v)));
    pushField(dispItems, '显示生成调试面板', orig.async.showDebug, next.async.showDebug, v => escapeHtml(formatBool(v)));
    pushField(dispItems, '行内自动渲染卡片', orig.display.autoRender, next.display.autoRender, v => escapeHtml(formatBool(v)));
    const fmtSizeMode = (m) => (m === 'percent' ? '按宽度百分比 (%)' : '按最大高度限制 (px)');
    pushField(dispItems, '图片尺寸限制方式', orig.display.sizeMode, next.display.sizeMode, v => escapeHtml(fmtSizeMode(v)));
    pushField(dispItems, '图片最大高度 (px)', orig.display.maxHeight, next.display.maxHeight, v => escapeHtml(String(v)));
    pushField(dispItems, '图片宽度百分比 (%)', orig.display.widthPercent, next.display.widthPercent, v => escapeHtml(String(v)));
    if (dispItems.length > 0) sections.push({ title: '规划提示词与显示', items: dispItems });

    if (sections.length === 0) {
        return {
            html: '<p style="opacity:0.75;">未检测到任何更改。</p>',
            hasChanges: false,
            count: 0,
        };
    }

    const html = sections
        .map(sec => `<h4>${escapeHtml(sec.title)}</h4><ul>${sec.items.join('')}</ul>`)
        .join('');

    return {
        html,
        hasChanges: true,
        count,
    };
}
