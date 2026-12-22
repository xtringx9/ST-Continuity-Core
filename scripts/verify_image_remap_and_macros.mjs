// scripts/verify_image_remap_and_macros.mjs
// 验证本次 6 组新增功能与修复（全部零 ST 依赖、仅使用通用虚构测试名）：
// 1. display.sizeMode (maxHeight / percent) 归一化与钳制
// 2. 服装 canon 字段四维度触发与 drop 覆盖
// 3. chatu8 角色/服装导入 nameCN(|) / nameEN / 下划线空格归一化与 fallbackCharacterPresets
// 4. chatu8 历史迁移提示词解析、去重扫描推荐、批量重映射写回（保留 images/activeImageId/anchor/migratedFrom）
// 5. {{ccore_image_current_plan}}、补充配图与槽位修改默认提示词（用户输入置顶）
// 6. parseCharacterAndOutfitAiOutput 同时解析角色与默认服装

import assert from 'node:assert/strict';

import {
    DEFAULT_IMAGE_CONFIG,
    normalizeImageConfig,
} from '../src/config/imageConfigTemplate.js';
import {
    OUTFIT_FIELDS,
    normalizeOutfitEntry,
    computeOutfitFieldStates,
} from '../src/services/image/imageOutfitModel.js';
import { extractChatu8Characters } from '../src/services/image/chatu8CharacterImporterCore.js';
import {
    extractChatu8Outfits,
    matchOutfitOwnerCharacter,
} from '../src/services/image/chatu8OutfitImporterCore.js';
import {
    parseChatu8MigratedPrompt,
    scanMigratedSlotsForRemap,
    applyChatu8RemapToMessages,
} from '../src/services/image/chatu8PromptRemapperCore.js';
import {
    DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL,
    DEFAULT_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultSupplementImagePrompt,
    buildDefaultSlotEditPrompt,
    expandImagePlanPlaceholders,
    expandSlotEditPrompt,
    resolveImagePlanningPromptCore,
} from '../src/services/image/imagePlanPromptCore.js';
import {
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    LEGACY_CHAR_AI_PROMPT_LABELS,
    expandCharacterAiPrompt,
    buildOutfitCompanionPromptAddon,
    parseCharacterAndOutfitAiOutput,
} from '../src/services/image/characterAiPromptCore.js';
import {
    DEFAULT_OUTFIT_AI_PROMPT_LABEL,
    LEGACY_OUTFIT_AI_PROMPT_LABELS,
    expandOutfitAiPrompt,
} from '../src/services/image/outfitAiPromptCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
}

console.log('--- verify_image_remap_and_macros.mjs ---');

test('1. display.sizeMode / maxHeight / widthPercent 默认值与钳制', () => {
    assert.equal(DEFAULT_IMAGE_CONFIG.display.sizeMode, 'maxHeight');
    assert.equal(DEFAULT_IMAGE_CONFIG.display.maxHeight, 520);
    assert.equal(DEFAULT_IMAGE_CONFIG.display.widthPercent, 60);
    assert.equal('maxWidth' in DEFAULT_IMAGE_CONFIG.display, false);

    const normPercent = normalizeImageConfig({
        display: { autoRender: true, sizeMode: 'percent', maxHeight: 50, widthPercent: 180 },
    });
    assert.equal(normPercent.display.sizeMode, 'percent');
    assert.equal(normPercent.display.maxHeight, 120);
    assert.equal(normPercent.display.widthPercent, 100);

    const normFallback = normalizeImageConfig({
        display: { sizeMode: 'invalid_mode', maxHeight: 9999, widthPercent: 5 },
    });
    assert.equal(normFallback.display.sizeMode, 'maxHeight');
    assert.equal(normFallback.display.maxHeight, 2000);
    assert.equal(normFallback.display.widthPercent, 15);
});

test('2. 服装 canon 字段四维度触发与 drop 控制', () => {
    assert.equal(OUTFIT_FIELDS.length, 8);
    assert.equal(OUTFIT_FIELDS[0].id, 'canon');

    const outfit = normalizeOutfitEntry({
        id: 'o_acad',
        name: '学院制服',
        fields: { canon: 'academy uniform', upper: 'white shirt, blazer', lower: 'pleated skirt' },
    });

    const frontSfw = computeOutfitFieldStates(outfit, { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' });
    assert.equal(frontSfw.find(s => s.field.id === 'canon')?.active, true);

    const backSfw = computeOutfitFieldStates(outfit, { view: 'back', head: 'on', upper: 'sfw', lower: 'none' });
    assert.equal(backSfw.find(s => s.field.id === 'canon')?.active, true);

    const bothNsfw = computeOutfitFieldStates(outfit, { view: 'front', head: 'on', upper: 'nsfw', lower: 'nsfw' });
    assert.equal(bothNsfw.find(s => s.field.id === 'canon')?.active, false);

    const bothNone = computeOutfitFieldStates(outfit, { view: 'front', head: 'on', upper: 'none', lower: 'none' });
    assert.equal(bothNone.find(s => s.field.id === 'canon')?.active, false);

    const droppedCanon = computeOutfitFieldStates(outfit, { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' }, { drop: ['outfit_canon'] });
    assert.equal(droppedCanon.find(s => s.field.id === 'canon')?.active, false);
    assert.equal(droppedCanon.find(s => s.field.id === 'upper')?.active, true);

    const droppedAll = computeOutfitFieldStates(outfit, { view: 'front', head: 'on', upper: 'sfw', lower: 'sfw' }, { drop: ['outfit'] });
    assert.equal(droppedAll.find(s => s.field.id === 'canon')?.active, false);
});

test('3. Chatu8 nameCN(|)/nameEN 与下划线空格反查 + fallbackCharacterPresets', () => {
    const charRes = extractChatu8Characters({
        characterPresets: {
            k1: {
                nameCN: '爱丽丝|小爱|莉丝',
                nameEN: 'Alice_Wonder|Alice W',
                characterTraits: '1girl, blonde hair',
            },
        },
    });
    assert.equal(charRes.items.length, 1);
    assert.equal(charRes.items[0].name, '爱丽丝');
    assert.ok(charRes.items[0].aliases.includes('小爱'));
    assert.ok(charRes.items[0].aliases.includes('Alice_Wonder'));
    assert.ok(charRes.items[0].aliases.includes('Alice W'));

    // 服装 JSON 不含 characterPresets，依靠 fallbackCharacterPresets 完成英文→中文反查
    const outfitOnlyJson = {
        outfitPresets: {
            u1: {
                nameCN: '学院制服|冬装制服',
                nameEN: 'Academy Uniform',
                canon: 'academy uniform',
                upperBody: 'white shirt, blazer',
                character: 'Alice Wonder',
            },
        },
    };
    const fallbackChars = {
        c1: {
            nameCN: '爱丽丝|小爱',
            nameEN: 'Alice_Wonder',
        },
    };
    const outfitRes = extractChatu8Outfits(outfitOnlyJson, { fallbackCharacterPresets: fallbackChars });
    assert.equal(outfitRes.items.length, 1);
    assert.equal(outfitRes.items[0].name, '学院制服');
    assert.equal(outfitRes.items[0].fields.canon, 'academy uniform');

    const localChars = [{ id: 'ch_alice', name: '爱丽丝', aliases: [] }];
    const hit = matchOutfitOwnerCharacter(outfitRes.items[0], localChars);
    assert.ok(hit);
    assert.equal(hit.character.id, 'ch_alice');
    assert.equal(hit.viaLookup, true);
});

test('4. Chatu8 迁移原提示词解析、去重扫描与批量重映射（无损保留图片与锚点）', () => {
    const rawPrompt = [
        'Scene Composition:sfw, 1girl, 1boy, hetero, indoors, bedroom, close-up, from behind, 832x1216',
        'Character 1 Prompt:${"name":"Alice", "angle":"from behind", "upperBody":"sfw", "lowerBody":"hidden"}$, ${"name":"Academy Uniform", "upperBody":"visible", "lowerBody":"hidden"}$, girl, back to viewer, target#holding hands|centers:C2',
        'Character 1 UC:background characters, eyes, nsfw',
        'Character 2 Prompt:${"name":"Bob", "angle":"from front", "upperBody":"sfw", "lowerBody":"hidden"}$, ${"name":"Grey Hoodie", "upperBody":"visible", "lowerBody":"hidden"}$, boy, gentle smile, source#holding hands|centers:C3',
        'Character 2 UC:background characters, fused bodies',
    ].join(';') + ';';

    const parsed = parseChatu8MigratedPrompt(rawPrompt);
    assert.equal(parsed.matched, true);
    assert.equal(parsed.size, '832x1216');
    assert.equal(parsed.scene.includes('832x1216'), false);
    assert.equal(parsed.characters.length, 2);
    assert.equal(parsed.characters[0].rawCharName, 'Alice');
    assert.equal(parsed.characters[0].rawOutfitName, 'Academy Uniform');
    assert.equal(parsed.characters[0].view, 'back');
    assert.equal(parsed.characters[0].upper, 'sfw');
    assert.equal(parsed.characters[0].lower, 'none');
    assert.equal(parsed.characters[0].pos, 'C2');
    assert.equal(parsed.characters[1].rawCharName, 'Bob');
    assert.equal(parsed.characters[1].rawOutfitName, 'Grey Hoodie');
    assert.equal(parsed.characters[1].pos, 'C3');

    const messages = [{
        mes: '正文段落',
        swipe_id: 0,
        ccore: {
            generators: {
                images: {
                    0: {
                        swipe_id: 0,
                        swipes: {
                            0: {
                                text: '',
                                source: 'migrated',
                                slots: [{
                                    slotId: 's1',
                                    anchor: { quote: '正文段落', para: 0, occurrence: 0, at: 'after' },
                                    prompt: { scene: rawPrompt, neg: '', nl: '', size: '832x1216', presetId: '', characters: [] },
                                    migratedFrom: { source: 'chatu8', md5: 'abc', rawPrompt, originalTag: 'orig' },
                                    images: [{ imageId: 'img_1', path: 'ccore_images/test.png', seed: 42, createdAt: 123 }],
                                    activeImageId: 'img_1',
                                }],
                            },
                        },
                    },
                },
            },
        },
    }];

    const localChars = [
        { id: 'ch_alice', name: '爱丽丝', aliases: ['Alice'] },
        { id: 'ch_bob', name: '鲍勃', aliases: [] },
    ];
    const localOutfits = [
        { id: 'of_acad', name: '学院制服', aliases: ['Academy Uniform'] },
    ];

    const scan = scanMigratedSlotsForRemap(messages, {
        characters: localChars,
        outfits: localOutfits,
    });
    assert.equal(scan.slotCount, 1);
    assert.equal(scan.charItems.length, 2);
    assert.equal(scan.charItems.find(c => c.rawName === 'Alice')?.suggestedCharId, 'ch_alice');
    assert.equal(scan.outfitItems.find(o => o.rawName === 'Academy Uniform')?.suggestedOutfitId, 'of_acad');

    const res = applyChatu8RemapToMessages(messages, {
        charMap: { Alice: 'ch_alice', Bob: 'ch_bob' },
        outfitMap: { 'Academy Uniform': 'of_acad', 'Grey Hoodie': 'none' },
        characters: localChars,
        outfits: localOutfits,
        now: 999999,
    });
    assert.equal(res.changedSlots, 1);
    assert.equal(res.changedPlans, 1);

    const slotAfter = messages[0].ccore.generators.images[0].swipes[0].slots[0];
    assert.equal(slotAfter.slotId, 's1');
    assert.equal(slotAfter.activeImageId, 'img_1');
    assert.deepEqual(slotAfter.images, [{ imageId: 'img_1', path: 'ccore_images/test.png', seed: 42, createdAt: 123 }]);
    assert.equal(slotAfter.anchor.quote, '正文段落');
    assert.equal(slotAfter.migratedFrom.rawPrompt, rawPrompt);
    assert.equal(slotAfter.migratedFrom.remappedAt, 999999);
    assert.equal(slotAfter.prompt.characters[0].ref.charId, 'ch_alice');
    assert.equal(slotAfter.prompt.characters[0].ref.name, '爱丽丝');
    assert.equal(slotAfter.prompt.characters[0].ref.outfit, '学院制服');
    assert.equal(slotAfter.prompt.characters[0].ref.view, 'back');
    assert.equal(slotAfter.prompt.characters[0].ref.lower, 'none');
    assert.equal(slotAfter.prompt.characters[1].ref.outfit, 'none');
    assert.ok(messages[0].ccore.generators.images[0].swipes[0].text.includes('<ccore_image>'));

    // 默认不再重复扫描已处理槽位，includeRemapped=true 时可重新扫描
    assert.equal(scanMigratedSlotsForRemap(messages, { characters: localChars, outfits: localOutfits }).slotCount, 0);
    assert.equal(scanMigratedSlotsForRemap(messages, { characters: localChars, outfits: localOutfits, includeRemapped: true }).slotCount, 1);
});

test('5. 提示词改名、新宏与用户要求置顶模板', () => {
    assert.equal(DEFAULT_CHAR_AI_PROMPT_LABEL, '角色库默认提示词');
    assert.ok(LEGACY_CHAR_AI_PROMPT_LABELS.includes('角色库AI建卡与改字段'));
    assert.equal(DEFAULT_OUTFIT_AI_PROMPT_LABEL, '服装库默认提示词');
    assert.ok(LEGACY_OUTFIT_AI_PROMPT_LABELS.includes('服装库AI建卡与改字段'));
    assert.equal(DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL, '补充配图');
    assert.equal(DEFAULT_SLOT_EDIT_PROMPT_LABEL, '槽位修改默认提示词');

    const supTpl = buildDefaultSupplementImagePrompt();
    assert.ok(supTpl.startsWith('【补充要求】'), '补充配图模板首段必须是用户输入要求');
    assert.ok(supTpl.includes('{{ccore_image::plan}}'));

    const expandedSup = expandImagePlanPlaceholders(supTpl, {
        defaultSize: '832x1216',
        charLibText: '[charlib|name:爱丽丝]',
        currentPlanText: '<ccore_image>\n[scene|id:s1|tags:1girl]\n</ccore_image>',
    });
    assert.ok(expandedSup.includes('[scene|id:s1|tags:1girl]'));
    assert.ok(!expandedSup.includes('{{ccore_image::plan}}'));

    const resolvedSup = resolveImagePlanningPromptCore({
        entryContent: supTpl,
        defaultSize: '832x1216',
        charLibText: '[charlib|name:爱丽丝]',
        charsOnlyText: '[charlib|name:爱丽丝]',
        outfitsOnlyText: '[outfitlib|name:学院制服]',
        currentPlanText: '<ccore_image>\n[scene|id:s1|tags:1girl, sunset]\n</ccore_image>',
    });
    assert.ok(resolvedSup.prompt.includes('[scene|id:s1|tags:1girl, sunset]'));
    assert.ok(!resolvedSup.prompt.includes('（当前尚无已有配图方案）'));
    assert.ok(!resolvedSup.prompt.includes('{{ccore_image::plan}}'));

    const editTpl = buildDefaultSlotEditPrompt();
    assert.ok(editTpl.startsWith('【修改要求】\n{{ccore_image::edit_request}}'), '槽位修改模板首段必须是修改要求');
    const expandedEdit = expandSlotEditPrompt(editTpl, {
        userRequest: '改成背影并加强夕阳逆光',
        currentSlotText: '<ccore_image>\n[scene|id:s2|tags:1girl]\n</ccore_image>',
        charLibText: '[charlib|name:爱丽丝]',
        charsOnlyText: '[charlib|name:爱丽丝]',
        outfitsOnlyText: '[outfitlib|name:学院制服]',
        contextText: '她转身望向窗外。',
        defaultSize: '1216x832',
    });
    assert.ok(expandedEdit.startsWith('【修改要求】\n改成背影并加强夕阳逆光'));
    assert.ok(expandedEdit.includes('[scene|id:s2|tags:1girl]'));
    assert.ok(expandedEdit.includes('她转身望向窗外。'));
    assert.ok(expandedEdit.includes('1216x832'));

    // 双兼容校验：新命名空间 ccore_image:: 与旧扁平别名均可展开
    const mixedPlan = expandImagePlanPlaceholders(
        '{{ccore_image::size}}|{{ccore_image_default_size}}|{{ccore_image::chars}}|{{ccore_image::outfits}}|{{ccore_image::plan::current}}|{{ccore_image_current_plan}}',
        {
            defaultSize: '1024x1024',
            charLibText: '[charlib|name:A]\n[outfitlib|name:U]',
            charsOnlyText: '[charlib|name:A]',
            outfitsOnlyText: '[outfitlib|name:U]',
            currentPlanText: '<ccore_image>[scene|id:s9]</ccore_image>',
        },
    );
    assert.equal(
        mixedPlan,
        '1024x1024|1024x1024|[charlib|name:A]|[outfitlib|name:U]|<ccore_image>[scene|id:s9]</ccore_image>|<ccore_image>[scene|id:s9]</ccore_image>',
    );

    const charSchemaNew = expandCharacterAiPrompt('S={{ccore_image::char_schema}}', { schemaText: 'CHAR_SCHEMA' });
    const charSchemaOld = expandCharacterAiPrompt('S={{ccore_char_schema}}', { schemaText: 'CHAR_SCHEMA' });
    assert.ok(charSchemaNew.includes('S=CHAR_SCHEMA'));
    assert.ok(charSchemaOld.includes('S=CHAR_SCHEMA'));

    const outfitSchemaNew = expandOutfitAiPrompt('O={{ccore_image::outfit_schema}}', { schemaText: 'OUTFIT_SCHEMA' });
    const outfitSchemaOld = expandOutfitAiPrompt('O={{ccore_outfit_schema}}', { schemaText: 'OUTFIT_SCHEMA' });
    assert.ok(outfitSchemaNew.includes('O=OUTFIT_SCHEMA'));
    assert.ok(outfitSchemaOld.includes('O=OUTFIT_SCHEMA'));
});

test('7. 重映射将服装 hidden 转 drop:outfit_upper/lower，并将 charMeta.head:hidden 转 head:off', () => {
    const rawPrompt = [
        'Scene Composition:sfw, 1girl, close-up',
        'Character 1 Prompt:${"name":"Alice", "angle":"from front", "head":"hidden", "upperBody":"sfw", "lowerBody":"sfw"}$, ${"name":"Academy Uniform", "upperBody":"hidden", "lowerBody":"visible"}$, girl',
        'Character 2 Prompt:${"name":"Bob", "angle":"from side", "upperBody":"sfw", "lowerBody":"sfw"}$, ${"name":"Grey Hoodie", "upperBody":"visible", "lowerBody":"hidden"}$, boy',
    ].join(';') + ';';

    const messages = [{
        mes: '段落',
        swipe_id: 0,
        ccore: {
            generators: {
                images: {
                    0: {
                        swipe_id: 0,
                        swipes: {
                            0: {
                                text: '',
                                source: 'migrated',
                                slots: [{
                                    slotId: 's1',
                                    anchor: { quote: '段落', para: 0, occurrence: 0, at: 'after' },
                                    prompt: { scene: rawPrompt, neg: '', nl: '', size: '832x1216', presetId: '', characters: [] },
                                    migratedFrom: { source: 'chatu8', md5: 'h1', rawPrompt, originalTag: 'orig' },
                                    images: [],
                                    activeImageId: '',
                                }],
                            },
                        },
                    },
                },
            },
        },
    }];

    applyChatu8RemapToMessages(messages, {
        charMap: { Alice: 'ch_alice', Bob: 'ch_bob' },
        outfitMap: { 'Academy Uniform': 'of_acad', 'Grey Hoodie': 'of_hoodie' },
        characters: [{ id: 'ch_alice', name: '爱丽丝' }, { id: 'ch_bob', name: '鲍勃' }],
        outfits: [{ id: 'of_acad', name: '学院制服' }, { id: 'of_hoodie', name: '卫衣' }],
    });

    const chars = messages[0].ccore.generators.images[0].swipes[0].slots[0].prompt.characters;
    assert.equal(chars[0].ref.head, 'off');
    assert.deepEqual(chars[0].ref.drop, ['outfit_upper']);
    assert.equal(chars[1].ref.view, 'side');
    assert.equal(chars[1].ref.head, 'on');
    assert.deepEqual(chars[1].ref.drop, ['outfit_lower']);
});

test('6. parseCharacterAndOutfitAiOutput 同时解析角色与默认服装', () => {
    const addon = buildOutfitCompanionPromptAddon();
    assert.ok(addon.includes('<ccore_outfit>'));
    assert.ok(addon.includes('[outfit_meta|'));
    assert.ok(addon.includes('[field|id:'));

    const raw = [
        '[char_meta|name:爱丽丝|aliases:Alice|group:学院|notes:新建]',
        '[field|id:hair|mode:replace|tags:blonde hair, long hair]',
        '[outfit_meta|name:学院制服|aliases:Academy Uniform|group:学院]',
        '[outfit_field|id:canon|tags:academy uniform]',
        '[outfit_field|id:upper|tags:white shirt, navy blazer]',
        '[outfit_field|id:lower|tags:pleated skirt, knee highs]',
    ].join('\n');

    const res = parseCharacterAndOutfitAiOutput(raw, [
        { id: 'hair', key: 'hair', label: '发型' },
    ]);
    assert.equal(res.meta.name, '爱丽丝');
    assert.equal(res.fieldSuggestions.length, 1);
    assert.ok(res.outfitDraft);
    assert.equal(res.outfitDraft.name, '学院制服');
    assert.equal(res.outfitDraft.fields.canon, 'academy uniform');
    assert.equal(res.outfitDraft.fields.upper, 'white shirt, navy blazer');
    assert.equal(res.outfitDraft.fields.lower, 'pleated skirt, knee highs');
});

console.log(`ALL ${passed} TESTS PASSED!`);
