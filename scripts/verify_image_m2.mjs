// M2 回归验证：paragraphAnchor / imagePlanModel / imagePlanParser / imagePlanPromptCore / promptAssemblerCore / buildStNaiPayload
// 运行：node scripts/verify_image_m2.mjs

import {
    IMAGE_CARD_ATTR,
    normalizeQuoteText,
    normalizeFuzzyText,
    stripMarkdownToPlainText,
    splitPlainTextToParagraphs,
    extractDomParagraphs,
    findAllQuoteMatches,
    locateAnchorInParagraphs,
    computeAnchorForQuote,
} from '../src/services/image/paragraphAnchor.js';
import {
    PRESET_NONE_SENTINEL,
    normalizeGridPosition,
    normalizeCharRef,
    normalizeSlot,
    normalizeImagePlan,
    nextSlotId,
    createEmptySlot,
} from '../src/services/image/imagePlanModel.js';
import {
    extractBalancedBracketTags,
    parsePipeKeyValues,
    parseImagePlanText,
    formatImagePlanSummary,
    serializeImagePlanToTags,
} from '../src/services/image/imagePlanParser.js';
import {
    buildDefaultImagePlanPrompt,
    expandImagePlanPlaceholders,
    resolveImagePlanningPromptCore,
} from '../src/services/image/imagePlanPromptCore.js';
import { assembleSlotPromptCore } from '../src/services/image/promptAssemblerCore.js';
import { buildStNaiPayload, buildNaiDirectPayload } from '../src/services/image/naiPayload.js';

let failures = 0;
function assert(cond, msg) {
    if (cond) {
        console.log('✅ PASS:', msg);
    } else {
        console.error('❌ FAIL:', msg);
        failures++;
    }
}

function assertDeepEqual(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        console.log('✅ PASS:', msg);
    } else {
        console.error(`❌ FAIL: ${msg}\n  actual:   ${a}\n  expected: ${e}`);
        failures++;
    }
}

// ============================================================
// 1. paragraphAnchor.js（切段与锚点定位 + Mock DOM 跳过自有卡片）
// ============================================================
assert(normalizeQuoteText('她推开  木门\r\n  风铃轻响') === '她推开 木门 风铃轻响', 'normalizeQuoteText 折叠空白与换行');
assert(normalizeFuzzyText('“她停下...”') === '"她停下…"', 'normalizeFuzzyText 统一弯引号与省略号');

const mdText = [
    '## 第一幕',
    '',
    '她推开**木门**，*风铃*轻响。',
    '',
    '窗外下起了暴雨……她又说了一句：“走吧。”',
    '',
    '窗外下起了暴雨……他没有回头。',
].join('\n');
const plainParas = splitPlainTextToParagraphs(mdText);
assert(plainParas.length === 4, 'splitPlainTextToParagraphs 剥离 Markdown 并切出 4 段');
assert(plainParas[1].text === '她推开木门，风铃轻响。', 'splitPlainTextToParagraphs 正确剥离加粗斜体');

const matchesRepeat = findAllQuoteMatches(plainParas, '窗外下起了暴雨');
assert(matchesRepeat.length === 2 && matchesRepeat[0].paraIndex === 2 && matchesRepeat[1].paraIndex === 3, 'findAllQuoteMatches 命中多次出现段落');

const fuzzyMatch = findAllQuoteMatches(plainParas, '窗外下起了暴雨...');
assert(fuzzyMatch.length === 2 && fuzzyMatch[0].fuzzy === true, 'findAllQuoteMatches 支持 ... -> … 模糊匹配');

const calcSecond = computeAnchorForQuote(plainParas, '窗外下起了暴雨', 'before', 1);
assertDeepEqual(calcSecond, {
    quote: '窗外下起了暴雨',
    para: 3,
    occurrence: 1,
    at: 'before',
    matched: true,
}, 'computeAnchorForQuote 计算第 2 次出现落点');

const locByQuote = locateAnchorInParagraphs(plainParas, { quote: '窗外下起了暴雨', para: 0, occurrence: 1, at: 'before' });
assert(locByQuote.matchedBy === 'quote' && locByQuote.para === 3 && locByQuote.at === 'before', 'locateAnchorInParagraphs 优先按 quote+occurrence 定位');

const locByPara = locateAnchorInParagraphs(plainParas, { quote: '不存在的句子', para: 1, occurrence: 0, at: 'after' });
assert(locByPara.matchedBy === 'para' && locByPara.para === 1, 'locateAnchorInParagraphs quote 缺失回退 para 索引');

const locByEnd = locateAnchorInParagraphs(plainParas, { quote: '不存在的句子', para: 99, occurrence: 0, at: 'before' });
assert(locByEnd.matchedBy === 'end' && locByEnd.para === 3 && locByEnd.at === 'after', 'locateAnchorInParagraphs para 越界回退消息末尾');

// 模拟 DOM：检验 extractDomParagraphs 跳过自有卡片节点且正确映射 <ul> 外部插槽
function mkText(text) {
    return { nodeType: 3, textContent: text };
}
function mkEl(tag, attrs = {}, children = []) {
    const el = {
        nodeType: 1,
        nodeName: tag.toUpperCase(),
        attrs,
        childNodes: children,
        hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
        getAttribute: (k) => attrs[k] ?? null,
    };
    children.forEach(c => { c.parentNode = el; });
    return el;
}
const mockMesText = mkEl('div', { class: 'mes_text' }, [
    mkEl('p', {}, [mkText('第一段'), mkEl('em', {}, [mkText('正文')])]),
    mkEl('div', { [IMAGE_CARD_ATTR]: '1' }, [mkText('第一段正文 这是卡片干扰文本')]),
    mkEl('ul', {}, [
        mkEl('li', {}, [mkText('列表项一')]),
        mkEl('li', {}, [mkText('列表项二')]),
    ]),
]);
const domParas = extractDomParagraphs(mockMesText);
assert(domParas.length === 3, 'extractDomParagraphs 跳过自有卡片节点并提取 3 个段落');
assert(domParas[0].text === '第一段正文', 'extractDomParagraphs 合并行内子节点文本');
assert(domParas[1].insertAfterNode?.nodeName === 'UL', 'extractDomParagraphs 将 LI 卡片挂载锚点安全定位于 UL 外层');

// ============================================================
// 2. imagePlanModel.js
// ============================================================
assert(normalizeGridPosition('b3') === 'B3', 'normalizeGridPosition 规范化小写网格坐标');
assert(normalizeGridPosition('0.25, 0.75') === '0.25,0.75', 'normalizeGridPosition 保留合法浮点');
assert(normalizeGridPosition('Z9') === '', 'normalizeGridPosition 拒绝非法网格');
assert(nextSlotId([{ slotId: 's1' }, { slotId: 's3' }]) === 's2', 'nextSlotId 顺编最小未用 ID');

const emptySlot = createEmptySlot({ slotId: 's1', para: 2, quote: '她推开木门', defaultSize: '1216x832' });
assert(emptySlot.prompt.size === '1216x832' && emptySlot.anchor.para === 2, 'createEmptySlot 正确初始化槽位');

const normPlan = normalizeImagePlan({
    text: '<image>...</image>',
    slots: [
        {
            slotId: 's1',
            images: [
                { imageId: 'img_1', path: 'user/images/ccore_images/img_1.png', seed: 42 },
                { imageId: 'img_2', path: 'user/images/ccore_images/img_2.png', seed: 99 },
            ],
            activeImageId: 'missing_id',
        },
    ],
});
assert(normPlan.slots[0].activeImageId === 'img_2', 'normalizeImagePlan 失效 activeImageId 自动回退末张图片');
assert(normalizeCharRef({ name: '角色A', view: 'back', upper: 'nsfw', add: ['eyewear', 'eyewear'] }).add.length === 1, 'normalizeCharRef 规范化 M3 引用结构并去重');

// ============================================================
// 3. imagePlanParser.js
// ============================================================
const balanced = extractBalancedBracketTags('[scene|tags:1girl, [weak_tag], 2::artist::|neg:blurry]');
assert(balanced.length === 1 && balanced[0].tagName === 'scene', 'extractBalancedBracketTags 括号深度计数保护 [weak_tag]');

const kvParsed = parsePipeKeyValues(balanced[0].inner, new Set(['tags', 'neg']));
assert(kvParsed.tags === '1girl, [weak_tag], 2::artist::' && kvParsed.neg === 'blurry', 'parsePipeKeyValues 仅按首个冒号拆分，保护 2::artist::');

const aiOutput = `
让我思考一下画面布局……这里不该被解析 [scene|tags:noise]

<image>
[scene|pos:她推开木门，风铃轻响。|at:after|size:832x1216|preset:油画风|tags:1boy, 1girl, [sunbeams], 2::artist::, ruins|neg:blurry]
[char|at:B3|tags:1boy, short white hair, standing|uc:fused bodies]
[char|ref:角色A|view:side|upper:nsfw|lower:none|add:eyewear,hat|drop:eyes|at:D3|tags:tactical vest, sleeping|uc:background characters]
</image>

<image>
[scene|pos:窗外下起了暴雨|at:before|size:1216x832|preset:none|tags:scenery, rain, window, night]
</image>

<image>
[scene|pos:窗外下起了暴雨|at:after|tags:scenery, rain, street]
</image>

<image>
[scene|pos:第四张超出限制|tags:extra]
</image>
`;

const parsedMulti = parseImagePlanText(aiOutput, {
    paragraphs: plainParas,
    defaultSize: '832x1216',
    resolvePresetId: (name) => (name === '油画风' ? { id: 'np_oil', missing: false } : { id: name, missing: true }),
});

assert(parsedMulti.slots.length === 4, 'parseImagePlanText 不截断合法槽位，保留全部 4 个有效 <image> 块并忽略思考文本中的伪标签');
assert(parsedMulti.slots[0].anchor.para === 1 && parsedMulti.slots[0].prompt.presetId === 'np_oil', 'parseImagePlanText 解析第 1 张锚点与预设映射');
assert(parsedMulti.slots[0].prompt.scene.includes('[sunbeams]') && parsedMulti.slots[0].prompt.scene.includes('2::artist::'), 'parseImagePlanText 保留 NAI 权重语法');
assert(parsedMulti.slots[0].prompt.characters.length === 2, 'parseImagePlanText 解析双角色');
assertDeepEqual(parsedMulti.slots[0].prompt.characters[1].ref, {
    charId: '',
    name: '角色A',
    outfit: '',
    view: 'side',
    head: 'on',
    upper: 'nsfw',
    lower: 'none',
    add: ['eyewear', 'hat'],
    drop: ['eyes'],
}, 'parseImagePlanText 完整保留 M3 ref 四维度与 add/drop');
assert(parsedMulti.slots[1].prompt.presetId === PRESET_NONE_SENTINEL && parsedMulti.slots[1].anchor.para === 2 && parsedMulti.slots[1].anchor.occurrence === 0, 'parseImagePlanText preset:none 映射为显式不用预设');
assert(parsedMulti.slots[2].anchor.para === 3 && parsedMulti.slots[2].anchor.occurrence === 1, 'parseImagePlanText 同 quote 自动按出现顺位递增分配第 2 次出现');

// 兼容单行 [image|...] 兜底
const singleLineRes = parseImagePlanText('[image|pos:第一段|tags:1girl, solo, forest]', { messageText: '第一段正文' });
assert(singleLineRes.slots.length === 1 && singleLineRes.slots[0].prompt.scene === '1girl, solo, forest', 'parseImagePlanText 兼容单行 [image|...] 直写兜底');
assert(formatImagePlanSummary({ slots: parsedMulti.slots }).includes('s1 · 段落 #2'), 'formatImagePlanSummary 生成可读摘要');

// ============================================================
// 4. imagePlanPromptCore.js
// ============================================================
const defaultPromptRes = resolveImagePlanningPromptCore({
    defaultSize: '1216x832',
});
assert(
    defaultPromptRes.usedDefault === true
    && defaultPromptRes.prompt.includes('1216x832')
    && defaultPromptRes.prompt.includes('source#')
    && !defaultPromptRes.prompt.includes('可用画风预设'),
    'resolveImagePlanningPromptCore 默认提示词展开尺寸、包含 NAI V4 速查且不含画风预设列表',
);

const combinedPromptRes = resolveImagePlanningPromptCore({
    entryContent: '条目指令：建议 {{ccore_image_max_slots}} 张，默认尺寸 {{ccore_image_default_size}}，旧宏 {{ccore_image_presets}}',
    entryRole: 'system',
    systemPrompt: '补充：视角 {{ccore_image_default_size}}',
    defaultSize: '1024x1024',
});
assert(
    combinedPromptRes.usedDefault === false
    && combinedPromptRes.role === 'system'
    && combinedPromptRes.prompt.includes('{{ccore_image_max_slots}}')
    && combinedPromptRes.prompt.includes('{{ccore_image_presets}}')
    && combinedPromptRes.prompt.includes('1024x1024'),
    'resolveImagePlanningPromptCore 组合提示词库条目与系统提示词并仅展开有效宏（不再替换已移除的 max_slots/presets）',
);
assert(expandImagePlanPlaceholders('{{ccore_image_charlib}}', { charLibText: '[charlib|name:A]' }) === '[charlib|name:A]', 'expandImagePlanPlaceholders 预留 charlib 占位符');

const unexpandedDefaultRes = resolveImagePlanningPromptCore({
    defaultSize: '768x1344',
    includeCharLibGuide: true,
    expand: false,
});
assert(
    unexpandedDefaultRes.usedDefault === true
    && unexpandedDefaultRes.prompt.includes('{{ccore_image::size}}')
    && unexpandedDefaultRes.prompt.includes('{{ccore_image::charlib}}')
    && !unexpandedDefaultRes.prompt.includes('768x1344'),
    'resolveImagePlanningPromptCore 在 expand=false 时保留 {{ccore_image::size}} 与 {{ccore_image::charlib}} 宏',
);

const unexpandedEntryRes = resolveImagePlanningPromptCore({
    entryContent: '尺寸 {{ccore_image_default_size}} 角色 {{ccore_image_charlib}}',
    defaultSize: '1024x1024',
    charLibText: '[charlib|name:Alice]',
    expand: false,
});
assert(
    unexpandedEntryRes.usedDefault === false
    && unexpandedEntryRes.prompt === '尺寸 {{ccore_image_default_size}} 角色 {{ccore_image_charlib}}',
    'resolveImagePlanningPromptCore 在 expand=false 时保留提示词库条目中的原始宏',
);

// ============================================================
// 5. promptAssemblerCore.js & buildStNaiPayload 角色合并
// ============================================================
const mockResolvePreset = (ref) => {
    if (ref === null) return { status: 'none', id: '', name: '', prefix: '', suffix: '', negative: '', missing: false, reason: '' };
    if (ref === undefined || ref === 'np_default') return { status: 'ok', id: 'np_default', name: '默认画风', prefix: 'masterpiece', suffix: 'best quality', negative: 'lowres', missing: false, reason: '' };
    return { status: 'missing', id: String(ref), name: String(ref), prefix: '', suffix: '', negative: '', missing: true, reason: `缺失 ${ref}` };
};

const assembledDefault = assembleSlotPromptCore(normalizeSlot({
    slotId: 's1',
    prompt: {
        scene: '1girl, castle',
        neg: 'watermark',
        size: '832x1216',
        presetId: '',
        characters: [{ pos: 'C3', tags: 'silver hair', uc: 'extra fingers' }],
    },
}), {
    imageConfig: { nai: { defaultSize: '832x1216', defaultPresetId: 'np_default' } },
    resolvePresetFn: mockResolvePreset,
});
assert(assembledDefault.request.presetId === undefined && assembledDefault.preview.positive === 'masterpiece, 1girl, castle, best quality', 'assembleSlotPromptCore 空 presetId 跟随默认预设');

const assembledNone = assembleSlotPromptCore(normalizeSlot({
    slotId: 's2',
    prompt: { scene: 'rain', presetId: PRESET_NONE_SENTINEL },
}), {
    imageConfig: { nai: { defaultSize: '832x1216', defaultPresetId: 'np_default' } },
    resolvePresetFn: mockResolvePreset,
});
assert(assembledNone.request.presetId === null && assembledNone.preview.positive === 'rain', 'assembleSlotPromptCore PRESET_NONE_SENTINEL 显式不用预设');

const assembledHook = assembleSlotPromptCore(normalizeSlot({
    slotId: 's3',
    prompt: {
        scene: 'ruins',
        characters: [{ ref: { charId: 'c1', name: 'A', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] }, pos: 'B3', tags: 'smiling', uc: '' }],
    },
}), {
    imageConfig: { nai: { defaultSize: '832x1216' } },
    resolvePresetFn: mockResolvePreset,
    characterResolverFn: (ch) => ({ prompt: `1girl, long hair, ${ch.tags}`, uc: 'short hair', pos: ch.pos }),
});
assert(assembledHook.request.characters[0].prompt === '1girl, long hair, smiling' && assembledHook.request.characters[0].uc === 'short hair', 'assembleSlotPromptCore 预留 characterResolverFn 钩子生效');

const stMultiPayload = buildStNaiPayload({
    prompt: '1girl, ruins',
    negative: 'lowres',
    characters: [{ pos: 'C3', prompt: '1girl, silver hair', uc: 'lowres, bad hands' }],
});
assert(stMultiPayload.prompt === '1girl, ruins, silver hair' && stMultiPayload.negative_prompt === 'lowres, bad hands', 'buildStNaiPayload 合并角色词并去重');

const v4CharOnlyPayload = buildNaiDirectPayload({
    prompt: '',
    negative: '',
    model: 'nai-diffusion-4-5-full',
    characters: [{ pos: 'C3', prompt: '1girl, silver hair', uc: 'bad hands' }],
});
assert(
    v4CharOnlyPayload.input === '1girl, silver hair'
    && v4CharOnlyPayload.parameters.v4_prompt.caption.base_caption === '1girl, silver hair'
    && !Object.prototype.hasOwnProperty.call(v4CharOnlyPayload.parameters.characterPrompts[0], 'enabled'),
    'buildNaiDirectPayload V4+ 空 scene 时自动用角色词兜底且不附带多余 enabled 字段',
);

const roundTripText = serializeImagePlanToTags({
    slots: [
        {
            anchor: { quote: '第一句', para: 0, occurrence: 1, at: 'before' },
            prompt: {
                size: '832x1216',
                presetId: PRESET_NONE_SENTINEL,
                scene: '2::artist::, [weak_tag], forest',
                neg: 'lowres',
                characters: [
                    {
                        ref: { charId: '', name: 'Alice', view: 'back', upper: 'nsfw', lower: 'sfw', add: ['blush'], drop: ['hat'] },
                        pos: 'B3',
                        tags: 'long hair',
                        uc: 'bad hands',
                    },
                ],
            },
        },
    ],
});
const roundTripParsed = parseImagePlanText(roundTripText, { messageText: '第一句\n\n第一句' });
assert(
    roundTripParsed.slots.length === 1
    && roundTripParsed.slots[0].anchor.at === 'before'
    && roundTripParsed.slots[0].anchor.occurrence === 1
    && roundTripParsed.slots[0].prompt.presetId === PRESET_NONE_SENTINEL
    && roundTripParsed.slots[0].prompt.scene === '2::artist::, [weak_tag], forest'
    && roundTripParsed.slots[0].prompt.characters[0].ref?.name === 'Alice'
    && roundTripParsed.slots[0].prompt.characters[0].ref?.view === 'back'
    && roundTripParsed.slots[0].prompt.characters[0].ref?.upper === 'nsfw'
    && roundTripParsed.slots[0].prompt.characters[0].ref?.add?.[0] === 'blush',
    'serializeImagePlanToTags 往返解析完整保留位置/preset:none/权重语法与 M3 ref',
);
assert(
    roundTripText.startsWith('<ccore_image>\n') && roundTripText.endsWith('\n</ccore_image>') && !roundTripText.includes('<image>'),
    'serializeImagePlanToTags 默认输出 <ccore_image>...</ccore_image>',
);
const ccorePreferred = parseImagePlanText(
    '<ccore_image>\n[scene|pos:第一句|tags:new format]\n</ccore_image>\n<image>\n[scene|pos:第一句|tags:old format]\n</image>',
    { messageText: '第一句' },
);
assert(
    ccorePreferred.slots.length === 1 && ccorePreferred.slots[0].prompt.scene === 'new format',
    'parseImagePlanText 优先解析 <ccore_image> 且不误混入旧 <image>',
);

if (failures > 0) {
    console.error(`\n❌ 总计失败: ${failures}`);
    process.exit(1);
}
console.log('\n🎉 M2 全部验证通过！');
