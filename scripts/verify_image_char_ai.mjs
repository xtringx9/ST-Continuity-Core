// scripts/verify_image_char_ai.mjs
// 纯逻辑验证：角色库 AI 建卡/改字段（动态 Schema、继承上下文、逐行标签解析、去重合并与差异应用规划）。
// 运行：node scripts/verify_image_char_ai.mjs

import assert from 'node:assert/strict';
import { createDefaultFields } from '../src/services/image/imageCharacterModel.js';
import {
    DEFAULT_CHAR_AI_PROMPT_LABEL,
    cleanJoinedTags,
    mergeFieldTags,
    buildCharacterFieldSchemaText,
    buildCharacterCurrentContextText,
    buildDefaultCharacterAiPrompt,
    buildOutfitCompanionPromptAddon,
    expandCharacterAiPrompt,
    parseCharacterAiOutput,
    planCharacterAiApply,
} from '../src/services/image/characterAiPromptCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

const fields = createDefaultFields();

test('cleanJoinedTags and mergeFieldTags deduplicate case-insensitively and preserve NAI weights', () => {
    assert.equal(cleanJoinedTags('long hair, 1.2::silver hair::, Long Hair,  blue eyes '), 'long hair, 1.2::silver hair::, blue eyes');
    assert.equal(mergeFieldTags('1girl, solo', 'SOLO, twintails, 1.1::ribbon::', 'append'), '1girl, solo, twintails, 1.1::ribbon::');
    assert.equal(mergeFieldTags('1girl, solo', 'twintails, ahoge', 'replace'), 'twintails, ahoge');
});

test('buildCharacterFieldSchemaText includes dynamic custom fields', () => {
    const customFields = [...fields, {
        id: 'custom_wings',
        key: 'wings',
        label: '背翼特征',
        group: 'torso',
        role: 'positive',
        default: 'on',
        when: { view: ['back', 'side'], head: [], upper: ['sfw', 'nsfw'], lower: [] },
        llmHint: '仅侧背展示翅膀',
    }];
    const schema = buildCharacterFieldSchemaText(customFields);
    assert.match(schema, /id:gender/);
    assert.match(schema, /id:custom_wings \| key:wings \| 名称:背翼特征/);
    assert.match(schema, /仅侧背展示翅膀/);
});

test('buildCharacterCurrentContextText distinguishes own fields, inherited read-only fields, and empty fields', () => {
    const base = {
        id: 'base_1',
        name: '基础角色A',
        group: '测试组',
        fields: { gender: '1girl', hair: 'long hair', eyes: 'blue eyes' },
    };
    const variant = {
        id: 'var_1',
        name: '变体角色A',
        extendsCharId: 'base_1',
        fields: { hair: 'short hair', outfit_upper: 'school blazer' },
    };
    const text = buildCharacterCurrentContextText(variant, fields, [base, variant]);
    assert.match(text, /修改变体角色（存在基底继承）/);
    assert.match(text, /继承基底角色：基础角色A/);
    assert.match(text, /hair\(发型发色\): short hair/);
    assert.match(text, /gender\(性别\/主体\) \[继承只读\]: 1girl/);
    assert.match(text, /eyes\(眼睛\) \[继承只读\]: blue eyes/);
});

test('expandCharacterAiPrompt replaces all placeholders and safely preserves special regex characters', () => {
    const tpl = buildDefaultCharacterAiPrompt();
    const out = expandCharacterAiPrompt(tpl, {
        schemaText: 'SCHEMA_$&_PLACE',
        currentText: 'CURRENT_STATE',
        requestText: 'Give $1 twintails',
    });
    assert.match(out, /SCHEMA_\$&\_PLACE/);
    assert.match(out, /CURRENT_STATE/);
    assert.match(out, /Give \$1 twintails/);
    assert.equal(out.includes('{{ccore_char_schema}}'), false);

    // Omitted placeholders get appended automatically
    const customOut = expandCharacterAiPrompt('Only system guide', {
        schemaText: 'S1',
        currentText: 'C1',
        requestText: 'R1',
    });
    assert.match(customOut, /S1/);
    assert.match(customOut, /R1/);
});

test('parseCharacterAiOutput parses fenced [char_meta|...] and [field|...], handles key/label fallback & unmapped', () => {
    const raw = [
        '好的，以下为整理结果：',
        '```text',
        '[char_meta|name:新主角|aliases:小主, Protagonist|group:现代日常|notes:改为冬季风格并补全背面]',
        '[field|id:hair|mode:replace|tags:1.2::silver hair::, twintails, ribbon]',
        '[field|id:可摘配饰|mode:append|tags:navy scarf, silver earring]',
        '[field|key:uc|tags:long hair, lowres]',
        '[field|id:unknown_slot|tags:halo, floating crystals]',
        '```',
    ].join('\n');

    const parsed = parseCharacterAiOutput(raw, fields);
    assert.equal(parsed.meta.name, '新主角');
    assert.deepEqual(parsed.meta.aliases, ['小主', 'Protagonist']);
    assert.equal(parsed.meta.group, '现代日常');
    assert.equal(parsed.meta.notes, '改为冬季风格并补全背面');
    assert.equal(parsed.fieldSuggestions.length, 3);
    assert.deepEqual(parsed.fieldSuggestions.map(s => s.fieldId), ['hair', 'accessories', 'uc']);
    assert.equal(parsed.fieldSuggestions[1].mode, 'append');
    assert.equal(parsed.unmapped.length, 1);
    assert.equal(parsed.unmapped[0].rawId, 'unknown_slot');
    assert.equal(parsed.unmapped[0].tags, 'halo, floating crystals');
});

test('planCharacterAiApply merges append/replace fields accurately and preserves existing assets', () => {
    const baseChar = {
        id: 'c_1',
        name: '旧角色',
        aliases: ['Old'],
        group: '旧组',
        avatarPath: 'user/images/ccore_images/char_avatar_1.png',
        avatarPaths: ['user/images/ccore_images/char_avatar_1.png'],
        extendsCharId: 'parent_1',
        fields: {
            hair: 'short hair',
            accessories: 'white ribbon',
            eyes: 'amber eyes',
        },
        defaultOverrides: { eyewear: 'off' },
    };

    const parsed = parseCharacterAiOutput([
        '[char_meta|name:被改名|aliases:NewAlias|group:新组]',
        '[field|id:hair|mode:replace|tags:long silver hair]',
        '[field|id:accessories|mode:append|tags:silver earring, WHITE RIBBON]',
        '[field|id:uc|mode:replace|tags:short hair]',
    ].join('\n'), fields);

    const plan = planCharacterAiApply(baseChar, parsed, {
        hair: { selected: true, mode: 'replace', tags: 'long silver hair' },
        accessories: { selected: true, mode: 'append', tags: 'silver earring, WHITE RIBBON' },
        uc: { selected: false, mode: 'replace', tags: 'short hair' },
    }, {
        fields,
        applyMeta: { name: false, aliases: true, group: false },
    });

    assert.equal(plan.appliedCount, 2);
    assert.equal(plan.nextChar.name, '旧角色');
    assert.deepEqual(plan.nextChar.aliases, ['Old', 'NewAlias']);
    assert.equal(plan.nextChar.group, '旧组');
    assert.equal(plan.nextChar.extendsCharId, 'parent_1');
    assert.equal(plan.nextChar.fields.hair, 'long silver hair');
    assert.equal(plan.nextChar.fields.accessories, 'white ribbon, silver earring');
    assert.equal(plan.nextChar.fields.eyes, 'amber eyes');
    assert.equal(plan.nextChar.fields.uc, undefined);
    assert.equal(plan.nextChar.avatarPath, 'user/images/ccore_images/char_avatar_1.png');
    assert.equal(DEFAULT_CHAR_AI_PROMPT_LABEL, '角色库默认提示词');
});

test('default prompts omit group output and include canon conciseness rule; create mode respects fallbackGroup', () => {
    const charPrompt = buildDefaultCharacterAiPrompt();
    assert.match(charPrompt, /知名作品角色精简原则/);
    assert.match(charPrompt, /`canon`/);
    assert.equal(charPrompt.includes('|group:'), false);

    const outfitAddon = buildOutfitCompanionPromptAddon();
    assert.equal(outfitAddon.includes('|group:'), false);

    const parsedWithGroup = parseCharacterAiOutput([
        '[char_meta|name:新角色|group:AI猜测组]',
        '[field|id:gender|mode:replace|tags:1girl]',
    ].join('\n'), fields);

    const plan = planCharacterAiApply(null, parsedWithGroup, {}, {
        fields,
        applyMeta: { name: true, aliases: true, group: false },
        fallbackGroup: '手动组',
    });
    assert.equal(plan.nextChar.group, '手动组');
});

console.log(`All ${passed} character AI checks passed.`);
