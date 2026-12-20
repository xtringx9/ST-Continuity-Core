// src/services/image/outfitAiPromptCore.js
// 服装库 AI 辅助建卡 / 改字段纯核心逻辑（零 ST 依赖）：
// 动态 Schema 序列化、上下文拼装、[outfit_meta|...] / [field|id:...|mode:...|tags:...] 容错解析、标签去重合并与差异应用规划。

import {
    OUTFIT_FIELDS,
    OUTFIT_GROUP_LABELS,
    createOutfitId,
    normalizeOutfitEntry,
} from './imageOutfitModel.js';
import { cleanJoinedTags, mergeFieldTags } from './characterAiPromptCore.js';

export const DEFAULT_OUTFIT_AI_PROMPT_LABEL = '服装库默认提示词';
export const LEGACY_OUTFIT_AI_PROMPT_LABELS = Object.freeze(['服装库AI建卡与改字段']);

function splitTagItems(raw) {
    return String(raw ?? '')
        .replace(/[\r\n]+/g, ',')
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);
}

function formatWhenRule(when) {
    const w = when && typeof when === 'object' ? when : {};
    const parts = [];
    if (Array.isArray(w.view) && w.view.length) parts.push(`视角:${w.view.join('/')}`);
    if (Array.isArray(w.head) && w.head.length) parts.push(`头:${w.head.join('/')}`);
    if (Array.isArray(w.upper) && w.upper.length) parts.push(`上:${w.upper.join('/')}`);
    if (Array.isArray(w.lower) && w.lower.length) parts.push(`下:${w.lower.join('/')}`);
    return parts.length ? parts.join(';') : '通用全触发';
}

/**
 * 序列化 7 个服装字段 Schema 文本
 * @returns {string}
 */
export function buildOutfitFieldSchemaText() {
    return OUTFIT_FIELDS.map(f => {
        const groupLabel = OUTFIT_GROUP_LABELS[f.group] || f.group || 'other';
        const roleLabel = f.role === 'negative' ? 'negative(负面)' : 'positive(正向)';
        const whenStr = formatWhenRule(f.when);
        const hint = f.llmHint ? ` | 说明:${f.llmHint}` : '';
        return `- id:${f.id} | key:${f.key || f.id} | 名称:${f.label || f.id} | 分组:${groupLabel} | 类型:${roleLabel} | 触发:${whenStr}${hint}`;
    }).join('\n');
}

/**
 * 序列化当前服装编辑上下文（新建 / 修改）
 * @param {Object|null} draftOutfit
 * @returns {string}
 */
export function buildOutfitCurrentContextText(draftOutfit) {
    if (!draftOutfit || typeof draftOutfit !== 'object') {
        return '模式：新建服装（当前尚无字段值，请根据服装描述与参考资料生成建议字段）。';
    }

    const norm = normalizeOutfitEntry(draftOutfit);
    const lines = [];
    lines.push('模式：修改现有服装');
    lines.push(`服装名：${norm.name || '(未命名)'}`);
    if (norm.aliases?.length) lines.push(`别称：${norm.aliases.join(', ')}`);
    if (norm.group) lines.push(`分组：${norm.group}`);

    const filledLines = [];
    const emptyIds = [];
    for (const f of OUTFIT_FIELDS) {
        const val = String(norm.fields?.[f.id] ?? '').trim();
        if (val) {
            filledLines.push(`  - ${f.id}(${f.label}): ${val}`);
        } else {
            emptyIds.push(`${f.id}(${f.label})`);
        }
    }

    lines.push('当前已有字段：');
    lines.push(filledLines.length ? filledLines.join('\n') : '  （无）');
    if (emptyIds.length) {
        lines.push(`当前空缺字段：${emptyIds.join(', ')}`);
    }
    return lines.join('\n');
}

/**
 * 默认的「服装库AI建卡与改字段」提示词模板
 * @returns {string}
 */
export function buildDefaultOutfitAiPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的服装拆解整理助手。',
        '请根据下方「服装字段 Schema」「当前服装状态」与「用户需求 / 参考资料」，将整套服装拆解到对应字段中。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 职责隔离：',
        '   - 不要写入角色本身的外貌特征（如发色、瞳色、体型、性别）；',
        '   - 若属知名作品制服或角色专属服装，将官方/Danbooru 专有服装或作品 Tag 填入 `canon`（普通日常/原创服装留空）；',
        '   - 帽子、发带、头饰等放 `headwear`；',
        '   - 上衣/外套/领结放 `upper`；仅背面可见的上衣结构（如水手服后领、露背拉链）放 `back_upper`；',
        '   - 裙裤/腿袜/鞋靴放 `lower`；仅背面可见的下装特征放 `back_lower`；',
        '   - 包、围巾、首饰、手套等可独立配饰放 `accessories`；',
        '   - 易误生成的相反服饰词（如短袖填 `long sleeves`）放入负面字段 `uc`。',
        '3. 增量意识：修改已有服装时，仅输出需要新增或修改的字段；无需改变的字段不要重复输出。',
        '4. 分组由用户手动管理：不要在 `[outfit_meta|...]` 中输出 `group` 字段。',
        '5. 若背面与正面视觉完全一致且用户未要求补充背面细节，可省略 `back_upper` / `back_lower`（渲染时会自动回退复用正面）。',
        '',
        '【严格输出格式（每套服装用 <ccore_outfit>...</ccore_outfit> 包裹；可一次输出多套服装块，若需附带角色也可用 <ccore_character>...</ccore_character> 混合输出；不要输出多余寒暄或 JSON）】',
        '<ccore_outfit>',
        '[outfit_meta|name:服装名|aliases:别名1,别名2|notes:一句话说明本次改动]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2, tag3]',
        '</ccore_outfit>',
        '（注：若仅想在原有字段基础上补充标签，可将 `mode:replace` 改为 `mode:append`；`tags:` 必须放在每行最后一列。）',
        '',
        '【服装字段 Schema】',
        '{{ccore_image::outfit_schema}}',
        '',
        '【当前服装状态】',
        '{{ccore_image::outfit_current}}',
        '',
        '【用户需求 / 参考资料】',
        '{{ccore_image::outfit_request}}',
    ].join('\n');
}

/**
 * 展开服装 AI 模板占位符（缺失占位符时自动补全在末尾）
 * @param {string} template
 * @param {{ schemaText?: string, charSchemaText?: string, currentText?: string, requestText?: string }} vars
 * @returns {string}
 */
export function expandOutfitAiPrompt(template, { schemaText = '', charSchemaText = '', currentText = '', requestText = '' } = {}) {
    let text = String(template ?? '').trim() || buildDefaultOutfitAiPrompt();
    const hasSchema = /\{\{\s*(?:ccore_image::outfit_schema|ccore_outfit_schema)\s*\}\}/i.test(text);
    const hasCharSchema = /\{\{\s*(?:ccore_image::char_schema|ccore_char_schema)\s*\}\}/i.test(text);
    const hasCurrent = /\{\{\s*(?:ccore_image::outfit_current|ccore_outfit_current)\s*\}\}/i.test(text);
    const hasRequest = /\{\{\s*(?:ccore_image::(?:outfit_request|char_request)|ccore_(?:outfit|char)_request)\s*\}\}/i.test(text);

    text = text
        .replace(/\{\{\s*(?:ccore_image::outfit_schema|ccore_outfit_schema)\s*\}\}/gi, () => schemaText)
        .replace(/\{\{\s*(?:ccore_image::char_schema|ccore_char_schema)\s*\}\}/gi, () => charSchemaText)
        .replace(/\{\{\s*(?:ccore_image::outfit_current|ccore_outfit_current)\s*\}\}/gi, () => currentText)
        .replace(/\{\{\s*(?:ccore_image::(?:outfit_request|char_request)|ccore_(?:outfit|char)_request)\s*\}\}/gi, () => requestText);

    const extras = [];
    if (!hasSchema && schemaText) extras.push(`【服装字段 Schema】\n${schemaText}`);
    if (!hasCharSchema && charSchemaText && /<ccore_character>/i.test(String(template ?? ''))) {
        extras.push(`【角色字段 Schema】\n${charSchemaText}`);
    }
    if (!hasCurrent && currentText) extras.push(`【当前服装状态】\n${currentText}`);
    if (!hasRequest && requestText) extras.push(`【用户需求 / 参考资料】\n${requestText}`);
    if (extras.length) {
        text = `${text}\n\n${extras.join('\n\n')}`;
    }
    return text;
}

function parsePipeAttrs(body, knownKeys) {
    const out = {};
    const keySet = new Set(knownKeys);
    const segments = [];
    let start = 0;
    const lower = body.toLowerCase();

    for (let i = 0; i < body.length; i++) {
        if (body[i] !== '|') continue;
        const rest = lower.slice(i + 1);
        const m = rest.match(/^\s*([a-z0-9_]+)\s*:/);
        if (m && keySet.has(m[1])) {
            segments.push(body.slice(start, i));
            start = i + 1;
        }
    }
    segments.push(body.slice(start));

    for (const seg of segments) {
        const colonIdx = seg.indexOf(':');
        if (colonIdx < 0) continue;
        const k = seg.slice(0, colonIdx).trim().toLowerCase();
        const v = seg.slice(colonIdx + 1).trim();
        if (keySet.has(k)) {
            out[k] = v;
        }
    }
    return out;
}

/**
 * 解析 LLM 返回的 `[outfit_meta|...]` 与 `[field|id:...|mode:...|tags:...]` 逐行结果
 * @param {string} rawText
 * @returns {{ meta: { name: string, aliases: string[], group: string, notes: string }, fieldSuggestions: Array<{ fieldId: string, mode: 'replace'|'append', tags: string }>, unmapped: Array<{ rawId: string, mode: 'replace'|'append', tags: string }> }}
 */
export function parseOutfitAiOutput(rawText) {
    const cleaned = String(rawText ?? '')
        .replace(/```[a-zA-Z]*\r?\n?/g, '')
        .replace(/```/g, '')
        .replace(/<\/?ccore_outfit\b[^>]*>/gi, '');

    const fieldById = new Map();
    const fieldByKey = new Map();
    const fieldByLabel = new Map();
    for (const f of OUTFIT_FIELDS) {
        fieldById.set(f.id.toLowerCase(), f);
        fieldByKey.set(f.key.toLowerCase(), f);
        fieldByLabel.set(f.label.toLowerCase(), f);
    }

    // 常见简写别名容错
    const aliasMap = {
        head: 'headwear',
        hat: 'headwear',
        upper_body: 'upper',
        upper_back: 'back_upper',
        upperback: 'back_upper',
        lower_body: 'lower',
        lower_back: 'back_lower',
        lowerback: 'back_lower',
        acc: 'accessories',
        accessory: 'accessories',
        neg: 'uc',
        negative: 'uc',
    };

    const resolveField = (rawKey) => {
        const k = String(rawKey ?? '').trim().toLowerCase();
        if (!k) return null;
        if (fieldById.has(k)) return fieldById.get(k);
        if (fieldByKey.has(k)) return fieldByKey.get(k);
        if (fieldByLabel.has(k)) return fieldByLabel.get(k);
        if (aliasMap[k]) return fieldById.get(aliasMap[k]) || null;
        return null;
    };

    const meta = { name: '', aliases: [], group: '', notes: '' };
    const fieldMap = new Map();
    const unmapped = [];

    const bracketPattern = /\[(outfit_meta|outfit_field|field)\|([^\]]+)\]/gi;
    let match;
    while ((match = bracketPattern.exec(cleaned)) !== null) {
        const tagType = match[1].toLowerCase();
        const body = match[2];

        if (tagType === 'outfit_meta') {
            const attrs = parsePipeAttrs(body, ['name', 'aliases', 'alias', 'group', 'notes', 'note']);
            if (attrs.name) meta.name = attrs.name.trim();
            const rawAlias = attrs.aliases ?? attrs.alias ?? '';
            if (rawAlias) meta.aliases = splitTagItems(rawAlias);
            if (attrs.group) meta.group = attrs.group.trim();
            const noteVal = attrs.notes ?? attrs.note ?? '';
            if (noteVal) meta.notes = noteVal.trim();
            continue;
        }

        if (tagType === 'field' || tagType === 'outfit_field') {
            const attrs = parsePipeAttrs(body, ['id', 'key', 'field', 'mode', 'tags', 'tag', 'value']);
            const rawId = attrs.id || attrs.key || attrs.field || '';
            const mode = String(attrs.mode || 'replace').trim().toLowerCase() === 'append' ? 'append' : 'replace';
            const rawTags = attrs.tags ?? attrs.tag ?? attrs.value ?? '';
            const tags = cleanJoinedTags(rawTags);
            const target = resolveField(rawId);
            if (!target) {
                if (rawId || tags) {
                    unmapped.push({ rawId: rawId || '(未知字段)', mode, tags });
                }
                continue;
            }
            const prev = fieldMap.get(target.id);
            if (prev && tags) {
                prev.tags = cleanJoinedTags(`${prev.tags}, ${tags}`);
                if (mode === 'append') prev.mode = 'append';
            } else {
                fieldMap.set(target.id, {
                    fieldId: target.id,
                    mode,
                    tags,
                });
            }
        }
    }

    return {
        meta,
        fieldSuggestions: [...fieldMap.values()],
        unmapped,
    };
}

/**
 * 构建逐字段 Diff 预览并规划写入 `upsertOutfit` 的最终服装对象
 * @param {Object|null} baseOutfit
 * @param {ReturnType<typeof parseOutfitAiOutput>} parsed
 * @param {Record<string, { selected?: boolean, mode?: 'replace'|'append', tags?: string }>} [selectionMap={}]
 * @param {{ applyMeta?: { name?: boolean, aliases?: boolean, group?: boolean }, fallbackGroup?: string, createIdFn?: Function }} [options]
 * @returns {{ nextOutfit: Object, rows: Array<Object>, appliedCount: number }}
 */
export function planOutfitAiApply(baseOutfit, parsed, selectionMap = {}, {
    applyMeta = { name: true, aliases: true, group: false },
    fallbackGroup = '',
    createIdFn = createOutfitId,
} = {}) {
    const isCreate = !baseOutfit || typeof baseOutfit !== 'object';
    const working = isCreate
        ? normalizeOutfitEntry({
            id: createIdFn(),
            name: parsed?.meta?.name || 'AI 新建服装',
            aliases: parsed?.meta?.aliases || [],
            group: (applyMeta.group && parsed?.meta?.group) ? parsed.meta.group : (fallbackGroup || ''),
            fields: {},
        })
        : normalizeOutfitEntry({ ...baseOutfit, fields: { ...(baseOutfit.fields || {}) } });

    if (!isCreate && parsed?.meta) {
        if (applyMeta.name && parsed.meta.name) working.name = parsed.meta.name;
        if (applyMeta.aliases && parsed.meta.aliases?.length) {
            const seen = new Set(working.aliases.map(a => a.toLowerCase()));
            for (const a of parsed.meta.aliases) {
                if (!seen.has(a.toLowerCase())) {
                    seen.add(a.toLowerCase());
                    working.aliases.push(a);
                }
            }
        }
        if (applyMeta.group && parsed.meta.group) working.group = parsed.meta.group;
    }

    const fieldById = new Map(OUTFIT_FIELDS.map(f => [f.id, f]));
    const rows = [];
    let appliedCount = 0;

    for (const sug of (parsed?.fieldSuggestions || [])) {
        const fid = sug.fieldId;
        const fieldDef = fieldById.get(fid);
        if (!fieldDef) continue;

        const oldVal = String(working.fields?.[fid] ?? '').trim();
        const sel = selectionMap && selectionMap[fid] ? selectionMap[fid] : {};
        const selected = sel.selected !== undefined ? Boolean(sel.selected) : true;
        const mode = sel.mode === 'append' ? 'append' : (sel.mode === 'replace' ? 'replace' : sug.mode);
        const suggestedVal = sel.tags !== undefined ? cleanJoinedTags(sel.tags) : cleanJoinedTags(sug.tags);
        const nextVal = mergeFieldTags(oldVal, suggestedVal, mode);

        let status = 'unchanged';
        if (!oldVal && nextVal) status = 'added';
        else if (oldVal !== nextVal) status = 'changed';

        rows.push({
            fieldId: fid,
            label: fieldDef.label || fieldDef.key || fid,
            group: fieldDef.group || 'main',
            role: fieldDef.role || 'positive',
            oldVal,
            suggestedVal,
            nextVal,
            mode,
            status,
            selected,
        });

        if (selected && status !== 'unchanged') {
            if (nextVal) working.fields[fid] = nextVal;
            else delete working.fields[fid];
            appliedCount += 1;
        }
    }

    return {
        nextOutfit: normalizeOutfitEntry(working),
        rows,
        appliedCount,
    };
}
