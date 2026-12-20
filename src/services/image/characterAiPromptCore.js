// src/services/image/characterAiPromptCore.js
// 角色库 AI 辅助建卡 / 改字段纯核心逻辑（零 ST 依赖）：
// 动态 Schema 序列化、上下文拼装、[char_meta|...] / [field|...] 容错解析、标签去重合并与差异应用规划。

import {
    FIELD_GROUP_LABELS,
    createCharacterId,
    normalizeCharacterEntry,
    resolveEffectiveCharacter,
} from './imageCharacterModel.js';

export const DEFAULT_CHAR_AI_PROMPT_LABEL = '角色库默认提示词';
export const DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL = '角色与服装联合生成';
export const LEGACY_CHAR_AI_PROMPT_LABELS = Object.freeze(['角色库AI建卡与改字段']);

function splitTagItems(raw) {
    return String(raw ?? '')
        .replace(/[\r\n]+/g, ',')
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean);
}

/**
 * 清理逗号分隔标签并按大小写不敏感去重，保留原始权重写法与顺序
 * @param {string} raw
 * @returns {string}
 */
export function cleanJoinedTags(raw) {
    const out = [];
    const seen = new Set();
    for (const item of splitTagItems(raw)) {
        const key = item.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out.join(', ');
}

/**
 * 合并字段标签（replace 覆盖清洗 / append 追加去重合并）
 * @param {string} oldVal
 * @param {string} newVal
 * @param {'replace'|'append'} [mode='replace']
 * @returns {string}
 */
export function mergeFieldTags(oldVal, newVal, mode = 'replace') {
    if (mode === 'append') {
        const merged = [...splitTagItems(oldVal), ...splitTagItems(newVal)];
        return cleanJoinedTags(merged.join(', '));
    }
    return cleanJoinedTags(newVal);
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
 * 将当前激活字段定义序列化为精简 Schema（动态感知自定义字段）
 * @param {Array<Object>} fields
 * @returns {string}
 */
export function buildCharacterFieldSchemaText(fields = []) {
    const list = (Array.isArray(fields) ? fields : []).filter(Boolean);
    if (list.length === 0) return '（当前字段定义为空）';
    return list.map(f => {
        const groupLabel = FIELD_GROUP_LABELS[f.group] || f.group || 'other';
        const roleLabel = f.role === 'negative' ? 'negative(负面)' : 'positive(正向)';
        const whenStr = formatWhenRule(f.when);
        const hint = f.llmHint ? ` | 说明:${f.llmHint}` : '';
        return `- id:${f.id} | key:${f.key || f.id} | 名称:${f.label || f.id} | 分组:${groupLabel} | 类型:${roleLabel} | 触发:${whenStr}${hint}`;
    }).join('\n');
}

/**
 * 序列化当前角色编辑上下文（新建 / 编辑 / 变体继承只读参考）
 * @param {Object|null} draftChar
 * @param {Array<Object>} fields
 * @param {Array<Object>} [allCharacters=[]]
 * @returns {string}
 */
export function buildCharacterCurrentContextText(draftChar, fields = [], allCharacters = []) {
    if (!draftChar || typeof draftChar !== 'object') {
        return '模式：新建角色（当前尚无字段值，请根据设定与需求生成建议字段）。';
    }

    const norm = normalizeCharacterEntry(draftChar);
    const eff = resolveEffectiveCharacter(norm, allCharacters);
    const lines = [];
    lines.push(`模式：${norm.extendsCharId ? '修改变体角色（存在基底继承）' : '修改现有角色'}`);
    lines.push(`角色名：${norm.name || '(未命名)'}`);
    if (norm.aliases?.length) lines.push(`别称：${norm.aliases.join(', ')}`);
    if (norm.group) lines.push(`分组：${norm.group}`);
    if (eff.directBase) {
        lines.push(`继承基底角色：${eff.directBase.name}（id:${eff.directBase.id}）——未改动且无需覆写的继承字段请留空/不要输出`);
    }

    const filledLines = [];
    const inheritedLines = [];
    const emptyIds = [];
    for (const f of (Array.isArray(fields) ? fields : [])) {
        if (!f?.id) continue;
        const ownVal = String(norm.fields?.[f.id] ?? '').trim();
        const effVal = String(eff.character?.fields?.[f.id] ?? '').trim();
        if (ownVal) {
            filledLines.push(`  - ${f.id}(${f.label}): ${ownVal}`);
        } else if (eff.inheritedFieldIds.has(f.id) && effVal) {
            inheritedLines.push(`  - ${f.id}(${f.label}) [继承只读]: ${effVal}`);
        } else {
            emptyIds.push(`${f.id}(${f.label})`);
        }
    }

    lines.push('当前自身已有字段：');
    lines.push(filledLines.length ? filledLines.join('\n') : '  （无）');
    if (inheritedLines.length) {
        lines.push('当前继承基底的有效字段（无需改动则不要输出）：');
        lines.push(inheritedLines.join('\n'));
    }
    if (emptyIds.length) {
        lines.push(`当前空缺字段：${emptyIds.join(', ')}`);
    }
    return lines.join('\n');
}

/**
 * 默认的「角色库AI建卡与改字段」提示词模板（默认放入「生图」提示词组）
 * @returns {string}
 */
export function buildDefaultCharacterAiPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的角色视觉设定整理助手。',
        '请根据下方「可用字段 Schema」「当前角色状态」与「用户需求 / 角色资料」，将外貌、服饰、隐私与负面特征精确拆分到对应字段中。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 知名作品角色精简原则：若该角色是 NovelAI 可通过 Danbooru 角色标签直接识别的知名动漫/游戏/作品角色，优先填写 `canon`（官方角色名与作品名 Tag）和 `gender`，其他外貌字段尽量精简——避免重复堆砌 `canon` 已隐含的常规外貌细节，仅保留最具辨识度、易出错或与原作设定存在差异的补充/覆写特征。',
        '3. 职责隔离：',
        '   - 发型拆分：主发色与整体发型（长度、扎法）写入 `hair`，刘海与前发/鬓发单独写入 `bangs`（仅正面/侧面命中），后脑发尾与背面发饰写入 `head_back`；',
        '   - 头部五官/发型特征勿写入躯干或服装字段；',
        '   - 身体体型与皮肤细节勿混入服装字段；',
        '   - 仅背面可见的特征（如后脑发饰、背部疤痕/纹身、背影隐私）放入对应背面字段；',
        '   - 易串味或需要屏蔽的元素（如短发角色排斥 `long hair`）写入负面字段 `uc`。',
        '4. 增量与变体意识：若当前角色已有字段或继承自基底角色，仅输出需要新增或修改的字段；无需改变或继承即可的字段不要重复输出。',
        '5. 分组由用户手动管理：不要在 `[char_meta|...]` 中输出 `group` 字段。',
        '6. 若无法从资料确定某字段内容且用户未要求编造，可省略该行。',
        '',
        '【严格输出格式（每个角色用 <ccore_character>...</ccore_character> 包裹；可一次输出多个角色块，若需附带服装也可用 <ccore_outfit>...</ccore_outfit> 混合输出；不要输出多余寒暄或 JSON）】',
        '<ccore_character>',
        '[char_meta|name:角色名|aliases:别名1,别名2|notes:一句话说明本次改动]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2, tag3]',
        '</ccore_character>',
        '（注：若仅想在原有字段基础上补充标签，可将 `mode:replace` 改为 `mode:append`；`tags:` 必须放在每行最后一列。）',
        '',
        '【可用字段 Schema】',
        '{{ccore_image::char_schema}}',
        '',
        '【当前角色状态】',
        '{{ccore_image::char_current}}',
        '',
        '【用户需求 / 角色参考资料】',
        '{{ccore_image::char_request}}',
    ].join('\n');
}

/**
 * 默认的「角色与服装联合生成」提示词模板（一次输出多个 <ccore_character> 与多个 <ccore_outfit>）
 * @returns {string}
 */
export function buildDefaultCharOutfitComboPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的角色与服装联合拆解助手。',
        '请根据下方「角色字段 Schema」「服装字段 Schema」与「用户需求 / 参考资料」，**一次性提取资料中出现的全部角色与全部服装**，并严格分离角色身体外貌与衣物配饰。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 角色与服装职责隔离：',
        '   - `<ccore_character>` 仅放角色本体特征（作品/官方名 `canon`、性别、发色发型 `hair`、刘海 `bangs`、后发/背饰 `head_back`、瞳色、体型、肤色、固定胎记/疤痕等）；**严禁**混入衣物、制服、鞋袜、可摘配饰。',
        '   - `<ccore_outfit>` 仅放衣物与配饰（官方制服名 `canon`、头饰 `headwear`、上装 `upper`、背面结构 `back_upper`、下装鞋袜 `lower`、背面下装 `back_lower`、独立配饰 `accessories`、负面 `uc`）；**严禁**混入发色、瞳色、性别、体型。',
        '3. 知名作品精简原则：若角色/制服可由 Danbooru 专有 Tag 直接识别，优先填入各自 `canon` 字段，其他字段只保留最具辨识度或易错的补充细节。',
        '4. 分组由用户手动管理：不要输出 `group` 字段；若资料含多名角色或多套服装，请按顺序全部输出，不要遗漏。',
        '',
        '【严格输出格式（不要输出多余寒暄、解释或 JSON）】',
        '<ccore_character>',
        '[char_meta|name:角色名|aliases:别名1,别名2|notes:可选说明]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2]',
        '</ccore_character>',
        '',
        '<ccore_outfit>',
        '[outfit_meta|name:服装名|aliases:别名1,别名2|notes:可选说明]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2]',
        '</ccore_outfit>',
        '',
        '【角色字段 Schema】',
        '{{ccore_image::char_schema}}',
        '',
        '【服装字段 Schema】',
        '{{ccore_image::outfit_schema}}',
        '',
        '【用户需求 / 参考资料】',
        '{{ccore_image::char_request}}',
    ].join('\n');
}

/**
 * 展开角色库 AI 模板占位符（缺失占位符时自动补全在末尾）
 * @param {string} template
 * @param {{ schemaText?: string, outfitSchemaText?: string, currentText?: string, requestText?: string }} vars
 * @returns {string}
 */
export function expandCharacterAiPrompt(template, { schemaText = '', outfitSchemaText = '', currentText = '', requestText = '' } = {}) {
    let text = String(template ?? '').trim() || buildDefaultCharacterAiPrompt();
    const hasSchema = /\{\{\s*(?:ccore_image::char_schema|ccore_char_schema)\s*\}\}/i.test(text);
    const hasOutfitSchema = /\{\{\s*(?:ccore_image::outfit_schema|ccore_outfit_schema)\s*\}\}/i.test(text);
    const hasCurrent = /\{\{\s*(?:ccore_image::char_current|ccore_char_current)\s*\}\}/i.test(text);
    const hasRequest = /\{\{\s*(?:ccore_image::(?:char_request|outfit_request)|ccore_(?:char|outfit)_request)\s*\}\}/i.test(text);

    text = text
        .replace(/\{\{\s*(?:ccore_image::char_schema|ccore_char_schema)\s*\}\}/gi, () => schemaText)
        .replace(/\{\{\s*(?:ccore_image::outfit_schema|ccore_outfit_schema)\s*\}\}/gi, () => outfitSchemaText)
        .replace(/\{\{\s*(?:ccore_image::char_current|ccore_char_current)\s*\}\}/gi, () => currentText)
        .replace(/\{\{\s*(?:ccore_image::(?:char_request|outfit_request)|ccore_(?:char|outfit)_request)\s*\}\}/gi, () => requestText);

    const extras = [];
    if (!hasSchema && schemaText) extras.push(`【可用字段 Schema】\n${schemaText}`);
    if (!hasOutfitSchema && outfitSchemaText && /<ccore_outfit>/i.test(String(template ?? ''))) {
        extras.push(`【服装字段 Schema】\n${outfitSchemaText}`);
    }
    if (!hasCurrent && currentText) extras.push(`【当前角色状态】\n${currentText}`);
    if (!hasRequest && requestText) extras.push(`【用户需求 / 角色参考资料】\n${requestText}`);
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
        // Look ahead for `<knownKey>:`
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
 * 解析 LLM 返回的 `[char_meta|...]` 与 `[field|id:...|mode:...|tags:...]` 逐行结果
 * @param {string} rawText
 * @param {Array<Object>} [fields=[]]
 * @returns {{ meta: { name: string, aliases: string[], group: string, notes: string }, fieldSuggestions: Array<{ fieldId: string, mode: 'replace'|'append', tags: string }>, unmapped: Array<{ rawId: string, mode: 'replace'|'append', tags: string }> }}
 */
export function parseCharacterAiOutput(rawText, fields = []) {
    const cleaned = String(rawText ?? '')
        .replace(/```[a-zA-Z]*\r?\n?/g, '')
        .replace(/```/g, '');

    const fieldById = new Map();
    const fieldByKey = new Map();
    const fieldByLabel = new Map();
    for (const f of (Array.isArray(fields) ? fields : [])) {
        if (!f || !f.id) continue;
        fieldById.set(String(f.id).trim().toLowerCase(), f);
        if (f.key) fieldByKey.set(String(f.key).trim().toLowerCase(), f);
        if (f.label) fieldByLabel.set(String(f.label).trim().toLowerCase(), f);
    }

    const resolveField = (rawKey) => {
        const k = String(rawKey ?? '').trim().toLowerCase();
        if (!k) return null;
        return fieldById.get(k) || fieldByKey.get(k) || fieldByLabel.get(k) || null;
    };

    const meta = { name: '', aliases: [], group: '', notes: '' };
    const fieldMap = new Map();
    const unmapped = [];

    const bracketPattern = /\[(char_meta|field)\|([^\]]+)\]/gi;
    let match;
    while ((match = bracketPattern.exec(cleaned)) !== null) {
        const tagType = match[1].toLowerCase();
        const body = match[2];

        if (tagType === 'char_meta') {
            const attrs = parsePipeAttrs(body, ['name', 'aliases', 'alias', 'group', 'notes', 'note']);
            if (attrs.name) meta.name = attrs.name.trim();
            const rawAlias = attrs.aliases ?? attrs.alias ?? '';
            if (rawAlias) meta.aliases = splitTagItems(rawAlias);
            if (attrs.group) meta.group = attrs.group.trim();
            const noteVal = attrs.notes ?? attrs.note ?? '';
            if (noteVal) meta.notes = noteVal.trim();
            continue;
        }

        if (tagType === 'field') {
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
 * 构建逐字段 Diff 预览并规划写入 `upsertCharacter` 的最终角色对象
 * @param {Object|null} baseChar
 * @param {ReturnType<typeof parseCharacterAiOutput>} parsed
 * @param {Record<string, { selected?: boolean, mode?: 'replace'|'append', tags?: string }>} [selectionMap={}]
 * @param {{ fields?: Array<Object>, applyMeta?: { name?: boolean, aliases?: boolean, group?: boolean }, fallbackGroup?: string, fallbackExtendsCharId?: string, createIdFn?: Function }} [options]
 * @returns {{ nextChar: Object, rows: Array<Object>, appliedCount: number }}
 */
export function planCharacterAiApply(baseChar, parsed, selectionMap = {}, {
    fields = [],
    applyMeta = { name: true, aliases: true, group: false },
    fallbackGroup = '',
    fallbackExtendsCharId = '',
    createIdFn = createCharacterId,
} = {}) {
    const isCreate = !baseChar || typeof baseChar !== 'object';
    const working = isCreate
        ? normalizeCharacterEntry({
            id: createIdFn(),
            name: parsed?.meta?.name || 'AI 新建角色',
            aliases: parsed?.meta?.aliases || [],
            group: (applyMeta.group && parsed?.meta?.group) ? parsed.meta.group : (fallbackGroup || ''),
            extendsCharId: fallbackExtendsCharId || '',
            fields: {},
            defaultOverrides: {},
        })
        : normalizeCharacterEntry({ ...baseChar, fields: { ...(baseChar.fields || {}) } });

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

    const fieldById = new Map((Array.isArray(fields) ? fields : []).filter(f => f?.id).map(f => [f.id, f]));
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
            group: fieldDef.group || 'base',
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
        nextChar: normalizeCharacterEntry(working),
        rows,
        appliedCount,
    };
}

/**
 * 勾选「同时生成一套默认服装」时追加到角色 AI 提示词末尾的约定片段
 * @returns {string}
 */
export function buildOutfitCompanionPromptAddon() {
    return [
        '',
        '【附加任务：同时输出该角色的默认服装】',
        '请在输出完角色 `<ccore_character>` 块后，额外输出 `<ccore_outfit>...</ccore_outfit>` 块（如有多套代表性服装可输出多个 `<ccore_outfit>` 块；字段仅限：canon/headwear/upper/back_upper/lower/back_lower/accessories/uc）：',
        '<ccore_outfit>',
        '[outfit_meta|name:默认服装名|aliases:可选别名]',
        '[field|id:upper|mode:replace|tags:tag1, tag2]',
        '[field|id:lower|mode:replace|tags:tag3, tag4]',
        '</ccore_outfit>',
        '规则：服装外貌词（衣物、制服、鞋袜、配饰、已知作品制服专有 Tag）只写入 `<ccore_outfit>` 块，不要混入角色身体 `<ccore_character>`；若属知名作品制服/专属服装，把专有服装 Tag 填入 `canon`（普通日常服装留空）；分组由用户手动管理，不要输出 `group` 字段。',
    ].join('\n');
}

const VALID_COMPANION_OUTFIT_FIELDS = new Set([
    'canon',
    'headwear',
    'upper',
    'back_upper',
    'lower',
    'back_lower',
    'accessories',
    'uc',
]);

const OUTFIT_FIELD_ALIAS_MAP = {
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

function parseSingleOutfitBlock(blockText) {
    const cleaned = String(blockText ?? '')
        .replace(/```[a-zA-Z]*\r?\n?/g, '')
        .replace(/```/g, '');
    const meta = { name: '', aliases: [], group: '', notes: '' };
    const fieldMap = new Map();
    const unmapped = [];
    const re = /\[(outfit_meta|outfit_field|field)\|([^\]]+)\]/gi;
    let m;
    while ((m = re.exec(cleaned)) !== null) {
        const tagType = m[1].toLowerCase();
        const body = m[2];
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
        const attrs = parsePipeAttrs(body, ['id', 'key', 'field', 'mode', 'tags', 'tag', 'value']);
        const rawId = attrs.id || attrs.key || attrs.field || '';
        const mode = String(attrs.mode || 'replace').trim().toLowerCase() === 'append' ? 'append' : 'replace';
        const tags = cleanJoinedTags(attrs.tags ?? attrs.tag ?? attrs.value ?? '');
        const low = String(rawId).trim().toLowerCase();
        const resolvedId = VALID_COMPANION_OUTFIT_FIELDS.has(low) ? low : (OUTFIT_FIELD_ALIAS_MAP[low] || '');
        if (!resolvedId) {
            if (rawId || tags) unmapped.push({ rawId: rawId || '(未知字段)', mode, tags });
            continue;
        }
        const prev = fieldMap.get(resolvedId);
        if (prev && tags) {
            prev.tags = cleanJoinedTags(`${prev.tags}, ${tags}`);
            if (mode === 'append') prev.mode = 'append';
        } else {
            fieldMap.set(resolvedId, { fieldId: resolvedId, mode, tags });
        }
    }
    const fieldsObj = {};
    for (const [k, v] of fieldMap.entries()) {
        if (v.tags) fieldsObj[k] = v.tags;
    }
    return {
        meta,
        fieldSuggestions: [...fieldMap.values()],
        unmapped,
        fields: fieldsObj,
    };
}

/**
 * 统一混用解析器：同时支持多个 <ccore_character> 与多个 <ccore_outfit> 块，
 * 也兼容未包裹标签的旧 [char_meta|...] / [outfit_meta|...] / [outfit_field|...] 混写输出。
 * @param {string} rawText
 * @param {Array<Object>} [charFields=[]]
 * @param {{ defaultKind?: 'character'|'outfit' }} [options]
 * @returns {{ characters: Array<Object>, outfits: Array<Object> }}
 */
export function parseMixedCharacterAndOutfitAiOutput(rawText, charFields = [], { defaultKind = 'character' } = {}) {
    const cleaned = String(rawText ?? '')
        .replace(/```[a-zA-Z]*\r?\n?/g, '')
        .replace(/```/g, '');

    const characters = [];
    const outfits = [];

    // 1. 提取全部显式 <ccore_character>...</ccore_character> 与 <ccore_outfit>...</ccore_outfit> 块
    const xmlBlockRe = /<(ccore_character|ccore_outfit)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    const leftover = cleaned.replace(xmlBlockRe, (full, tagName, inner) => {
        const kind = String(tagName || '').toLowerCase();
        if (kind === 'ccore_character') {
            const c = parseCharacterAiOutput(inner, charFields);
            if (c.meta.name || c.fieldSuggestions.length > 0) {
                characters.push(c);
            }
        } else if (kind === 'ccore_outfit') {
            const o = parseSingleOutfitBlock(inner);
            if (o.meta.name || o.fieldSuggestions.length > 0) {
                outfits.push(o);
            }
        }
        return '\n';
    });

    // 2. 处理标签外残留文本（兼容旧版未包裹多角色/多服装混写）
    const hasMeta = /\[(char_meta|outfit_meta)\|/i.test(leftover);
    if (hasMeta) {
        const metaStartRe = /(?=\[(?:char_meta|outfit_meta)\|)/gi;
        const segments = leftover.split(metaStartRe).map(s => s.trim()).filter(Boolean);
        for (const seg of segments) {
            if (/^\[char_meta\|/i.test(seg)) {
                // 若同一段混有旧 [outfit_field|...]，拆出伴生服装
                const c = parseCharacterAiOutput(seg, charFields);
                if (c.meta.name || c.fieldSuggestions.length > 0) {
                    characters.push(c);
                }
                if (/\[outfit_field\|/i.test(seg)) {
                    const onlyOutfitLines = (seg.match(/\[outfit_field\|[^\]]+\]/gi) || []).join('\n');
                    const o = parseSingleOutfitBlock(onlyOutfitLines);
                    if (o.fieldSuggestions.length > 0) {
                        if (!o.meta.name && c.meta.name) o.meta.name = `${c.meta.name}默认服装`;
                        outfits.push(o);
                    }
                }
            } else if (/^\[outfit_meta\|/i.test(seg)) {
                const o = parseSingleOutfitBlock(seg);
                if (o.meta.name || o.fieldSuggestions.length > 0) {
                    outfits.push(o);
                }
            }
        }
    } else {
        // 无 meta 标签时，按 [outfit_field|...] 与 defaultKind 归类裸 [field|...]
        const hasOutfitField = /\[outfit_field\|/i.test(leftover);
        const hasBareField = /\[field\|/i.test(leftover);
        if (defaultKind === 'outfit' && hasBareField) {
            const o = parseSingleOutfitBlock(leftover);
            if (o.meta.name || o.fieldSuggestions.length > 0) outfits.push(o);
        } else {
            if (hasBareField) {
                const c = parseCharacterAiOutput(leftover, charFields);
                if (c.meta.name || c.fieldSuggestions.length > 0) characters.push(c);
            }
            if (hasOutfitField) {
                const onlyOutfitLines = (leftover.match(/\[outfit_field\|[^\]]+\]/gi) || []).join('\n');
                const o = parseSingleOutfitBlock(onlyOutfitLines);
                if (o.fieldSuggestions.length > 0) outfits.push(o);
            }
        }
    }

    return { characters, outfits };
}

/**
 * 解析包含可选 `<ccore_outfit>` 或 `[outfit_meta|...]` / `[outfit_field|...]` 的角色 AI 输出（保持向后兼容）
 * @param {string} rawText
 * @param {Array<Object>} [fields=[]]
 * @returns {ReturnType<typeof parseCharacterAiOutput> & { outfitDraft: { name: string, aliases: string[], group: string, fields: Record<string, string> } | null }}
 */
export function parseCharacterAndOutfitAiOutput(rawText, fields = []) {
    const mixed = parseMixedCharacterAndOutfitAiOutput(rawText, fields, { defaultKind: 'character' });
    const firstChar = mixed.characters[0] || parseCharacterAiOutput('', fields);
    const firstOutfit = mixed.outfits[0] || null;
    const outfitDraft = firstOutfit && (firstOutfit.meta.name || Object.keys(firstOutfit.fields || {}).length > 0)
        ? {
            name: firstOutfit.meta.name || (firstChar.meta.name ? `${firstChar.meta.name}默认服装` : '默认服装'),
            aliases: firstOutfit.meta.aliases || [],
            group: firstOutfit.meta.group || firstChar.meta.group || '',
            fields: firstOutfit.fields || {},
        }
        : null;

    return {
        ...firstChar,
        outfitDraft,
    };
}
