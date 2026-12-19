// 服装库与提示词方案 A 回归验证脚本（零 ST 依赖）
// 运行：node scripts/verify_image_outfits.mjs

import {
    IMAGE_OUTFIT_SCHEMA_VERSION,
    OUTFIT_FIELDS,
    createEmptyImageOutfitStore,
    normalizeOutfitEntry,
    normalizeImageOutfitStore,
    listOutfitGroups,
    findOutfitInStore,
    computeOutfitFieldStates,
    toggleOutfitFieldInCharRef,
    findOrphanOutfitPreviewPaths,
    resolveActiveOutfitIds,
    getActiveOutfitsFromStore,
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
} from '../src/services/image/imageOutfitModel.js';
import {
    IMAGE_CHARACTER_SCHEMA_VERSION,
    DEFAULT_CHARACTER_FIELDS,
    normalizeCharacterEntry,
    normalizeImageCharacterStore,
    resolveEffectiveCharacter,
    removeOutfitReferencesFromCharacters,
} from '../src/services/image/imageCharacterModel.js';
import {
    buildCharLibEntry,
    buildCharLibDirectory,
    buildOutfitLibDirectory,
    resolveCharacterEntryCore,
} from '../src/services/image/characterResolverCore.js';
import {
    parseImagePlanText,
    serializeImagePlanToTags,
} from '../src/services/image/imagePlanParser.js';
import {
    extractChatu8Outfits,
    planChatu8OutfitImport,
    matchOutfitOwnerCharacter,
} from '../src/services/image/chatu8OutfitImporterCore.js';
import { generateImageConfigChangesSummary } from '../src/services/image/imageConfigDiff.js';
import {
    buildOutfitFieldSchemaText,
    buildOutfitCurrentContextText,
    buildDefaultOutfitAiPrompt,
    expandOutfitAiPrompt,
    parseOutfitAiOutput,
    planOutfitAiApply,
} from '../src/services/image/outfitAiPromptCore.js';
import {
    collectOutfitPreviewAssets,
    toggleFavoriteInStoreData,
} from '../src/services/image/ccoreMediaCore.js';
import { computeOrphanDiskImages } from '../src/services/image/imageIndexCore.js';
import { normalizeImageConfig } from '../src/config/imageConfigTemplate.js';

let failures = 0;
function assert(cond, msg) {
    if (cond) {
        console.log('✅ PASS:', msg);
    } else {
        console.error('❌ FAIL:', msg);
        failures++;
    }
}

// 1. 配置模板支持方案 A 独立默认 ID
const cfg = normalizeImageConfig({
    prompt: {
        planDefaultPromptId: 'p_plan',
        charAiPromptId: 'p_char',
        outfitAiPromptId: 'p_outfit',
        outfitAiPromptSeeded: true,
    },
});
assert(
    cfg.prompt.planDefaultPromptId === 'p_plan'
    && cfg.prompt.charAiPromptId === 'p_char'
    && cfg.prompt.outfitAiPromptId === 'p_outfit'
    && cfg.prompt.outfitAiPromptSeeded === true,
    'normalizeImageConfig 保留方案 A 独立默认 promptId 字段',
);

// 2. 服装模型 7 字段与归一化
assert(
    OUTFIT_FIELDS.length === 8
    && OUTFIT_FIELDS.map(f => f.id).join(',') === 'canon,headwear,upper,back_upper,lower,back_lower,accessories,uc',
    'OUTFIT_FIELDS 包含 8 个固定字段（含 canon、headwear 与正背上下装）',
);

const sailorOutfit = normalizeOutfitEntry({
    id: 'outfit_sailor',
    name: '夏季水手校服',
    group: '校园',
    aliases: ['水手服', '夏季水手校服', '夏服'],
    previewPath: '/user/images/ccore_images/outfit_preview_1.jpg',
    previewPaths: ['user/images/ccore_images/outfit_preview_1.jpg', 'user/images/ccore_images/outfit_preview_2.jpg'],
    fields: {
        headwear: 'white hair ribbon',
        upper: 'white sailor collar shirt, blue neckerchief',
        back_upper: 'sailor collar flap on back',
        lower: 'pleated navy skirt, white socks, loafers',
        accessories: 'school bag',
        uc: 'long sleeves',
    },
});
assert(
    sailorOutfit.aliases.length === 2
    && sailorOutfit.previewPath === 'user/images/ccore_images/outfit_preview_1.jpg'
    && sailorOutfit.previewPaths.length === 2,
    'normalizeOutfitEntry 去重别称并规范化多图预览路径',
);

const outfitStore = normalizeImageOutfitStore({
    outfits: [
        sailorOutfit,
        {
            id: 'outfit_casual',
            name: '周末便服',
            group: '日常',
            fields: {
                upper: 'yellow hoodie',
                lower: 'blue jeans',
            },
        },
    ],
});
assert(listOutfitGroups(outfitStore.outfits).join(',') === '日常,校园', 'listOutfitGroups 正确去重排序');
assert(findOutfitInStore(outfitStore, '水手服')?.id === 'outfit_sailor', 'findOutfitInStore 支持别名查找');

// 3. 四维度正交装配与背面回退
const frontStates = computeOutfitFieldStates(sailorOutfit, { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' });
const activeFront = frontStates.filter(s => s.active).map(s => s.field.id);
assert(
    activeFront.join(',') === 'headwear,upper,lower,accessories,uc',
    '正面全日常命中 headwear/upper/lower/accessories/uc（排除 back_upper）',
);

const backStatesWithOverride = computeOutfitFieldStates(sailorOutfit, { view: 'back', head: 'on', upper: 'sfw', lower: 'sfw' });
const activeBack = backStatesWithOverride.filter(s => s.active).map(s => s.field.id);
assert(
    activeBack.includes('back_upper')
    && !activeBack.includes('upper')
    && activeBack.includes('lower')
    && backStatesWithOverride.find(s => s.field.id === 'lower')?.fallbackFromFront === true,
    '背面视角：back_upper 非空时互斥替代 upper；back_lower 为空时自动回退复用 lower',
);

const headlessNsfwStates = computeOutfitFieldStates(sailorOutfit, { view: 'front', head: 'off', upper: 'nsfw', lower: 'sfw' });
const activeHeadlessNsfw = headlessNsfwStates.filter(s => s.active).map(s => s.field.id);
assert(
    !activeHeadlessNsfw.includes('headwear')
    && !activeHeadlessNsfw.includes('upper')
    && activeHeadlessNsfw.includes('lower'),
    'head:off 自动排除 headwear，upper:nsfw 自动排除 upper 并保留下装 lower',
);

// toggleOutfitFieldInCharRef & drop:outfit
let ref = { charId: 'c1', name: '角色A', outfit: '夏季水手校服', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw', add: [], drop: [] };
ref = toggleOutfitFieldInCharRef(ref, 'headwear', sailorOutfit, false);
assert(ref.drop.includes('outfit_headwear'), 'toggleOutfitFieldInCharRef 可关闭 headwear 写入 drop:outfit_headwear');
const afterDropStates = computeOutfitFieldStates(sailorOutfit, ref, ref);
assert(!afterDropStates.find(s => s.field.id === 'headwear')?.active, 'drop:outfit_headwear 正确关闭头饰');
ref = toggleOutfitFieldInCharRef(ref, 'headwear', sailorOutfit, true);
assert(!ref.drop.includes('outfit_headwear'), '再次开启自动清理冗余 drop:outfit_headwear');

const dropWholeStates = computeOutfitFieldStates(sailorOutfit, ref, { ...ref, drop: ['outfit'] });
assert(dropWholeStates.every(s => !s.active), 'drop:outfit 正确屏蔽整套服装');

// 4. 角色库 v6 移除 outfit_upper / outfit_lower、v7 新增 bangs + outfitIds/defaultOutfitId 继承
assert(IMAGE_CHARACTER_SCHEMA_VERSION === 7 && DEFAULT_CHARACTER_FIELDS.length === 21, '角色库默认字段为 21 项 (v7)');
assert(
    !DEFAULT_CHARACTER_FIELDS.some(f => f.id === 'outfit_upper' || f.id === 'outfit_lower'),
    'DEFAULT_CHARACTER_FIELDS 已移除 outfit_upper / outfit_lower',
);
const upgradedCharStore = normalizeImageCharacterStore({
    schemaVersion: 5,
    fields: [
        { id: 'gender', key: 'gender', label: '性别', group: 'base', role: 'positive', default: 'on', order: 1 },
        { id: 'outfit_upper', key: 'outfit_upper', label: '默认上装', group: 'accessory', role: 'positive', default: 'off', order: 2 },
        { id: 'outfit_lower', key: 'outfit_lower', label: '默认下装', group: 'accessory', role: 'positive', default: 'off', order: 3 },
    ],
    characters: [
        {
            id: 'char_base',
            name: '角色A',
            defaultOutfitId: 'outfit_sailor',
            outfitIds: ['outfit_casual'],
            fields: { gender: '1girl', outfit_upper: 'old shirt', outfit_lower: 'old skirt' },
            defaultOverrides: { outfit_upper: 'on' },
        },
        {
            id: 'char_var',
            name: '角色A变体',
            extendsCharId: 'char_base',
            fields: {},
        },
    ],
});
assert(
    upgradedCharStore.fields.length === 2
    && upgradedCharStore.fields.some(f => f.id === 'bangs')
    && upgradedCharStore.characters[0].fields.outfit_upper === undefined
    && upgradedCharStore.characters[0].defaultOverrides.outfit_upper === undefined
    && upgradedCharStore.characters[0].outfitIds.includes('outfit_sailor')
    && upgradedCharStore.characters[0].outfitIds.includes('outfit_casual'),
    'v5→v7 迁移自动清除 outfit_upper/outfit_lower，补齐 bangs，并把 defaultOutfitId 自动并入 outfitIds',
);

const varEff = resolveEffectiveCharacter(upgradedCharStore.characters[1], upgradedCharStore.characters);
assert(
    varEff.inheritedOutfits === true
    && varEff.character.defaultOutfitId === 'outfit_sailor'
    && varEff.character.outfitIds.length === 2,
    '变体角色自动继承基底的 defaultOutfitId 与 outfitIds',
);

const removedRefRes = removeOutfitReferencesFromCharacters(upgradedCharStore.characters, 'outfit_sailor');
assert(
    removedRefRes.changedCount === 1
    && removedRefRes.characters[0].defaultOutfitId === ''
    && !removedRefRes.characters[0].outfitIds.includes('outfit_sailor'),
    'removeOutfitReferencesFromCharacters 清理角色对已删除服装的引用',
);

// 5. [charlib|...|outfits:...] 与槽位展开优先级
const libEntry = buildCharLibEntry(upgradedCharStore.characters[0], upgradedCharStore.fields, upgradedCharStore.characters, outfitStore);
assert(
    libEntry.includes('outfits:夏季水手校服(默认), 周末便服'),
    `[charlib|...] 正确输出关联服装列表与默认标记: ${libEntry}`,
);

const defResolved = resolveCharacterEntryCore({ ref: { charId: 'char_base', name: '角色A', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' }, tags: 'smiling' }, upgradedCharStore, outfitStore);
assert(
    defResolved.outfitMode === 'default'
    && defResolved.prompt.includes('white sailor collar shirt')
    && defResolved.uc.includes('long sleeves'),
    '省略 outfit 时自动套用角色默认服装及负面词',
);

const expResolved = resolveCharacterEntryCore({ ref: { charId: 'char_base', name: '角色A', outfit: '周末便服', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' }, tags: 'walking' }, upgradedCharStore, outfitStore);
assert(
    expResolved.outfitMode === 'explicit'
    && expResolved.prompt.includes('yellow hoodie')
    && !expResolved.prompt.includes('sailor collar'),
    '显式指定 outfit:周末便服 正确覆盖角色默认服装',
);

const noneResolved = resolveCharacterEntryCore({ ref: { charId: 'char_base', name: '角色A', outfit: 'none', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' }, tags: 'pajamas' }, upgradedCharStore, outfitStore);
assert(
    noneResolved.outfitMode === 'none'
    && !noneResolved.prompt.includes('sailor collar')
    && noneResolved.prompt.includes('pajamas'),
    'outfit:none 明确不套用默认服装',
);

// 6. 解析与双向序列化
const rawPlan = `<ccore_image>
[scene|id:s1|pos:测试定位句|at:after|tags:1girl, classroom]
[char|ref:角色A|outfit:周末便服|view:back|drop:outfit_accessories|tags:turning back]
</ccore_image>`;
const parsed = parseImagePlanText(rawPlan, {
    messageText: '这是测试定位句。',
    resolveOutfitRef: (name) => {
        const hit = findOutfitInStore(outfitStore, name);
        return hit ? { id: hit.id, name: hit.name, missing: false } : { id: '', name, missing: true };
    },
});
assert(
    parsed.slots.length === 1
    && parsed.slots[0].prompt.characters[0].ref.outfit === '周末便服'
    && parsed.slots[0].prompt.characters[0].ref.drop.includes('outfit_accessories'),
    'parseImagePlanText 正确解析 outfit 与 drop:outfit_accessories',
);
const serialized = serializeImagePlanToTags({ slots: parsed.slots });
assert(serialized.includes('outfit:周末便服'), 'serializeImagePlanToTags 正确写回 outfit:...');

// 7. 智绘姬服装导入提取与规划
const chatu8Extracted = extractChatu8Outfits({
    outfitPresets: {
        sailor: {
            name: '夏日水手服',
            upperBody: 'white sailor top',
            upperBodyBack: 'sailor back flap',
            lowerBody: 'navy pleated skirt',
            lowerBodyBack: 'skirt back view',
            headwear: 'ribbon',
            accessories: 'bag, loafers',
            negativePrompt: 'long sleeves',
            character: '角色A',
            photoImageIds: ['img_1', 'img_2'],
            currentPhotoIndex: 1,
        },
        fallback_only: {
            name: '简单连衣裙',
            prompt: 'white sundress',
        },
    },
    configImageStorage: {
        img_1: { path: 'user/images/old/1.png' },
        img_2: { path: 'user/images/old/2.png' },
    },
});
assert(
    chatu8Extracted.items.length === 2
    && chatu8Extracted.items[0].fields.upper === 'white sailor top'
    && chatu8Extracted.items[0].fields.back_upper === 'sailor back flap'
    && chatu8Extracted.items[0].fields.lower === 'navy pleated skirt'
    && chatu8Extracted.items[0].fields.back_lower === 'skirt back view'
    && chatu8Extracted.items[0].fields.headwear === 'ribbon'
    && chatu8Extracted.items[0].fields.accessories === 'bag, loafers'
    && chatu8Extracted.items[0].fields.uc === 'long sleeves'
    && chatu8Extracted.items[0].ownerHint === '角色A'
    && chatu8Extracted.items[0].previewRefs.length === 2
    && chatu8Extracted.items[0].activePreviewIndex === 1
    && chatu8Extracted.items[1].fields.upper === 'white sundress',
    'extractChatu8Outfits 精确映射上/下装正背、头饰、配饰、负面、多图与通用 prompt 回退',
);
const importPlan = planChatu8OutfitImport(chatu8Extracted.items, outfitStore.outfits, { conflictMode: 'duplicate' });
assert(importPlan.createdCount === 2 && importPlan.toUpsert.length === 2, 'planChatu8OutfitImport 正常规划新增');

// 8. 服装 AI 辅助核心
const aiSchema = buildOutfitFieldSchemaText();
const aiCtx = buildOutfitCurrentContextText(sailorOutfit);
const aiPrompt = expandOutfitAiPrompt('Schema:\n{{ccore_outfit_schema}}\nReq:\n{{ccore_outfit_request}}', {
    schemaText: aiSchema,
    currentText: aiCtx,
    requestText: '改成冬季版本',
});
assert(aiPrompt.includes('back_upper') && aiPrompt.includes('改成冬季版本'), 'expandOutfitAiPrompt 正确展开模板占位符');

const aiParsed = parseOutfitAiOutput([
    '[outfit_meta|name:冬季水手校服|aliases:冬服|group:校园|notes:加了围巾与长袖]',
    '[field|id:upper|mode:replace|tags:long sleeves sailor shirt, scarf]',
    '[field|id:upper_back|mode:replace|tags:dark sailor flap]',
    '[field|id:accessories|mode:append|tags:red scarf]',
].join('\n'));
assert(
    aiParsed.meta.name === '冬季水手校服'
    && aiParsed.fieldSuggestions.some(s => s.fieldId === 'back_upper')
    && aiParsed.fieldSuggestions.length === 3,
    'parseOutfitAiOutput 正确解析 meta 与字段别名容错 (upper_back → back_upper)',
);
const aiApply = planOutfitAiApply(sailorOutfit, aiParsed, {});
assert(
    aiApply.appliedCount === 3
    && aiApply.nextOutfit.fields.accessories.includes('school bag')
    && aiApply.nextOutfit.fields.accessories.includes('red scarf'),
    'planOutfitAiApply 支持 replace 与 append 去重合并',
);
assert(
    !buildDefaultOutfitAiPrompt().includes('|group:'),
    'buildDefaultOutfitAiPrompt 不再要求 AI 输出 group 字段',
);
const outfitCreatePlan = planOutfitAiApply(null, aiParsed, {}, {
    applyMeta: { name: true, aliases: true, group: false },
    fallbackGroup: '手动服装组',
});
assert(
    outfitCreatePlan.nextOutfit.group === '手动服装组',
    'planOutfitAiApply 新建模式下默认保留手动 fallbackGroup，不被 AI group 覆盖',
);

// 9. 媒体资产收集、收藏分类与孤立图过滤
const outfitAssets = collectOutfitPreviewAssets(outfitStore);
assert(
    outfitAssets.length === 2 && outfitAssets[0].cat === 'ccore_outfit',
    'collectOutfitPreviewAssets 收集全部服装预览图并标记 ccore_outfit',
);
const favToggled = toggleFavoriteInStoreData({ tags: [], items: [] }, {
    path: 'user/images/ccore_images/outfit_preview_1.jpg',
    cat: 'ccore_outfit',
    label: '夏季水手校服',
});
assert(favToggled.favorited && favToggled.favData.items[0].cat === 'ccore_outfit', '收藏支持 ccore_outfit 分类');

const diskOrphans = computeOrphanDiskImages(
    [
        'user/images/ccore_images/outfit_preview_1.jpg',
        'user/images/ccore_images/outfit_preview_orphan.jpg',
    ],
    {
        index: { items: {} },
        characterStore: { characters: [] },
        outfitStore,
        promptLibrary: { groups: [] },
    },
);
assert(
    diskOrphans.length === 1 && diskOrphans[0] === 'user/images/ccore_images/outfit_preview_orphan.jpg',
    'computeOrphanDiskImages 不误报已引用服装预览图',
);
const outfitOrphans = findOrphanOutfitPreviewPaths(
    [
        'user/images/ccore_images/outfit_preview_1.jpg',
        'user/images/ccore_images/outfit_preview_unused.jpg',
        'user/images/ccore_images/char_avatar_unused.jpg',
    ],
    outfitStore.outfits,
);
assert(
    outfitOrphans.length === 1 && outfitOrphans[0] === 'user/images/ccore_images/outfit_preview_unused.jpg',
    'findOrphanOutfitPreviewPaths 仅筛查未被引用的 outfit_preview_* 图片',
);

// 10. 服装库 v2 绑定模型、目录生成与重映射
assert(IMAGE_OUTFIT_SCHEMA_VERSION === 2, '服装库 schemaVersion 升级至 2');
const boundOutfitStore = normalizeImageOutfitStore({
    schemaVersion: 1,
    outfits: [
        sailorOutfit,
        { id: 'outfit_casual', name: '周末便服', aliases: ['便服'], fields: { upper: 'hoodie' } },
    ],
    bindings: {
        cardDefaults: { 'card_1.png': ['outfit_sailor', 'deleted_outfit'] },
        chatOverrides: {
            'card_1.png::chat_empty': [],
            'card_1.png::chat_override': ['outfit_casual'],
        },
    },
});
assert(
    resolveActiveOutfitIds(boundOutfitStore, { cardKey: 'card_1.png' }).outfitIds.join(',') === 'outfit_sailor'
    && resolveActiveOutfitIds(boundOutfitStore, { cardKey: 'card_1.png', chatId: 'card_1.png::chat_empty' }).outfitIds.length === 0
    && resolveActiveOutfitIds(boundOutfitStore, { cardKey: 'card_1.png', chatId: 'card_1.png::chat_empty' }).source === 'chat'
    && getActiveOutfitsFromStore(boundOutfitStore, { cardKey: 'card_1.png', chatId: 'card_1.png::chat_override' }).outfits[0]?.name === '周末便服',
    '服装库支持角色卡默认、聊天覆盖与显式空数组屏蔽',
);
const remappedOutfitBinds = remapCardBindingInBindings(boundOutfitStore.bindings, 'card_1.png', 'card_2.png');
assert(
    remappedOutfitBinds.movedCardDefault === true
    && remappedOutfitBinds.movedChatOverrides === 2
    && !remappedOutfitBinds.bindings.cardDefaults['card_1.png']
    && remappedOutfitBinds.bindings.cardDefaults['card_2.png']?.join(',') === 'outfit_sailor',
    'remapCardBindingInBindings 正确迁移服装卡默认与聊天覆盖',
);
const deletedOutfitBinds = deleteCardBindingInBindings(remappedOutfitBinds.bindings, 'card_2.png');
assert(
    deletedOutfitBinds.removedCardDefault === true && deletedOutfitBinds.removedChatOverrides === 2,
    'deleteCardBindingInBindings 正确清理服装绑定',
);
const outfitDirText = buildOutfitLibDirectory(boundOutfitStore.outfits);
assert(
    outfitDirText.includes('[outfitlib|name:夏季水手校服|alias:水手服,夏服]')
    && outfitDirText.includes('[outfitlib|name:周末便服|alias:便服]'),
    'buildOutfitLibDirectory 生成 [outfitlib|...] 共享服装目录',
);

// 11. 智绘姬服装英文线索通过 characterPresets 反查中文名命中角色库
const lookupExtracted = extractChatu8Outfits({
    characterPresets: {
        preset_a: {
            chineseName: '星野凛',
            englishName: 'Hoshino Rin',
            triggers: '小凛',
        },
    },
    outfitPresets: {
        o1: {
            name: '冬日大衣',
            upperBody: 'winter coat',
            character: 'Hoshino Rin',
        },
    },
});
const matchedOwner = matchOutfitOwnerCharacter(lookupExtracted.items[0], [
    { id: 'c_rin', name: '星野凛', aliases: [] },
]);
assert(
    lookupExtracted.items[0].ownerCandidates.includes('星野凛')
    && matchedOwner?.character?.id === 'c_rin'
    && matchedOwner?.viaLookup === true,
    'extractChatu8Outfits + matchOutfitOwnerCharacter 通过智绘姬英文→中文反查精准命中纯中文角色库',
);

// 12. imageConfigDiff 输出 3 个默认提示词变更摘要
const diffSummary = generateImageConfigChangesSummary(
    { prompt: { planDefaultPromptId: '', charAiPromptId: '', outfitAiPromptId: '' } },
    { prompt: { planDefaultPromptId: 'p1', charAiPromptId: 'p2', outfitAiPromptId: 'p3' } },
    {
        promptNameById: new Map([
            ['p1', '默认配图规划'],
            ['p2', '角色建卡提示词'],
            ['p3', '服装建卡提示词'],
        ]),
    },
);
assert(
    diffSummary.hasChanges
    && diffSummary.html.includes('配图规划默认提示词')
    && diffSummary.html.includes('角色库默认提示词')
    && diffSummary.html.includes('服装库默认提示词'),
    'generateImageConfigChangesSummary 展示 3 个默认提示词 ID 变更摘要',
);

// 13. 按当前聊天/角色卡绑定过滤 [charlib] 的 outfits、默认服装与 [outfitlib]
const scopedOutfitStore = normalizeImageOutfitStore({
    schemaVersion: 2,
    outfits: [
        { id: 'out_a', name: '服装A', fields: { upper: 'shirt_a' } },
        { id: 'out_b', name: '服装B', fields: { upper: 'shirt_b' } },
        { id: 'out_c', name: '服装C', fields: { upper: 'shirt_c' } },
        { id: 'out_d', name: '服装D', fields: { upper: 'shirt_d' } },
    ],
    bindings: {
        cardDefaults: {},
        chatOverrides: {
            'chat_a': ['out_a'],
            'chat_b': ['out_b', 'out_c'],
            'chat_none': [],
        },
    },
});
const roleA = normalizeCharacterEntry({
    id: 'char_role_a',
    name: '角色A',
    fields: { gender: '1girl' },
    defaultOutfitId: 'out_a',
    outfitIds: ['out_a', 'out_b', 'out_c'],
});
const scopedCharStore = {
    fields: DEFAULT_CHARACTER_FIELDS,
    characters: [roleA],
};

const chatAActive = getActiveOutfitsFromStore(scopedOutfitStore, { chatId: 'chat_a' });
const chatACharDir = buildCharLibDirectory([roleA], DEFAULT_CHARACTER_FIELDS, [roleA], scopedOutfitStore, {
    allowedOutfitIds: new Set(chatAActive.outfitIds),
});
const chatAOutfitDir = buildOutfitLibDirectory(chatAActive.outfits);
assert(
    chatACharDir.includes('outfits:服装A(默认)')
    && !chatACharDir.includes('服装B')
    && !chatACharDir.includes('服装C')
    && chatAOutfitDir === '[outfitlib|name:服装A]',
    '聊天 A 仅露出角色 A 关联且在聊天 A 激活的服装 A',
);

const chatBActive = getActiveOutfitsFromStore(scopedOutfitStore, { chatId: 'chat_b' });
const chatBCharDir = buildCharLibDirectory([roleA], DEFAULT_CHARACTER_FIELDS, [roleA], scopedOutfitStore, {
    allowedOutfitIds: new Set(chatBActive.outfitIds),
});
const chatBOutfitDir = buildOutfitLibDirectory(chatBActive.outfits);
assert(
    chatBCharDir.includes('outfits:服装B, 服装C')
    && !chatBCharDir.includes('服装A')
    && !chatBCharDir.includes('(默认)')
    && chatBOutfitDir === '[outfitlib|name:服装B]\n[outfitlib|name:服装C]'
    && !chatBOutfitDir.includes('服装D'),
    '聊天 B 仅露出服装 B/C，不泄漏聊天 A 的服装 A 或未绑定服装 D',
);

const chatNoneActive = getActiveOutfitsFromStore(scopedOutfitStore, { chatId: 'chat_none' });
const chatNoneCharDir = buildCharLibDirectory([roleA], DEFAULT_CHARACTER_FIELDS, [roleA], scopedOutfitStore, {
    allowedOutfitIds: new Set(chatNoneActive.outfitIds),
});
const chatNoneOutfitDir = buildOutfitLibDirectory(chatNoneActive.outfits);
assert(
    !chatNoneCharDir.includes('outfits:') && chatNoneOutfitDir === '',
    '聊天未绑定服装时 charlib 不含 outfits 且 outfitlib 为空',
);

const chatBAutoDefault = resolveCharacterEntryCore(
    { ref: { charId: 'char_role_a', name: '角色A', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw', add: [], drop: [] } },
    scopedCharStore,
    scopedOutfitStore,
    { allowedDefaultOutfitIds: new Set(chatBActive.outfitIds) },
);
const chatBExplicitB = resolveCharacterEntryCore(
    { ref: { charId: 'char_role_a', name: '角色A', outfit: '服装B', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw', add: [], drop: [] } },
    scopedCharStore,
    scopedOutfitStore,
    { allowedDefaultOutfitIds: new Set(chatBActive.outfitIds) },
);
const chatBExplicitA = resolveCharacterEntryCore(
    { ref: { charId: 'char_role_a', name: '角色A', outfit: '服装A', view: 'front', head: 'on', upper: 'sfw', lower: 'sfw', add: [], drop: [] } },
    scopedCharStore,
    scopedOutfitStore,
    { allowedDefaultOutfitIds: new Set(chatBActive.outfitIds) },
);
assert(
    chatBAutoDefault.outfitMode === 'none'
    && !chatBAutoDefault.prompt.includes('shirt_a')
    && chatBExplicitB.outfitMode === 'explicit'
    && chatBExplicitB.prompt.includes('shirt_b')
    && chatBExplicitA.outfitMode === 'explicit'
    && chatBExplicitA.prompt.includes('shirt_a'),
    '聊天 B 省略 outfit 时不自动套用未激活的默认服装 A，显式指定仍兼容解析',
);

if (failures > 0) {
    console.error(`\n❌ 共 ${failures} 项失败`);
    process.exit(1);
}
console.log('\n🎉 服装库与提示词方案 A 验证全部通过！');
