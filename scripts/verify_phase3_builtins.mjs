// scripts/verify_phase3_builtins.mjs
// Phase 3 统一内置资产目录与提示词库「内置 / 自定义」分组单测（零 ST 依赖）

import assert from 'node:assert/strict';

import { builtinPrompts, builtinModules } from '../src/builtins/index.js';
import {
    BUILTIN_PROMPT_GROUP_KEYS,
    DEFAULT_IMAGE_PROMPT_GROUP_NAME,
    LEGACY_IMAGE_PROMPT_GROUP_NAME,
    DEFAULT_VOICE_PROMPT_GROUP_NAME,
    DEFAULT_MODULE_PROMPT_GROUP_NAME,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    IMAGE_GROUP_TYPE,
    buildDefaultImagePromptSpecs,
    buildDefaultVoicePromptSpecs,
    buildDefaultModulePromptSpecs,
    classifyPromptGroupKind,
    partitionPromptGroups,
} from '../src/builtins/prompts/index.js';
import {
    BUILTIN_MODULES_REGISTRY_VERSION,
    getBuiltinModules,
    isBuiltinModule,
    partitionModulesByOrigin,
} from '../src/builtins/modules/index.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('barrel exports expose builtinPrompts and builtinModules', () => {
    assert.equal(typeof builtinPrompts.buildDefaultImagePromptSpecs, 'function');
    assert.equal(typeof builtinPrompts.partitionPromptGroups, 'function');
    assert.equal(builtinModules.BUILTIN_MODULES_REGISTRY_VERSION, BUILTIN_MODULES_REGISTRY_VERSION);
});

test('buildDefaultImagePromptSpecs returns 6 valid unique specs', () => {
    const specs = buildDefaultImagePromptSpecs('832x1216');
    assert.equal(specs.length, 6);
    const labels = new Set();
    for (const s of specs) {
        assert.ok(s.key && s.label && typeof s.content === 'string' && s.content.trim().length > 0);
        assert.ok(!labels.has(s.label), `Duplicate label: ${s.label}`);
        labels.add(s.label);
    }
});

test('buildDefaultVoicePromptSpecs returns 5 valid unique specs', () => {
    const specs = buildDefaultVoicePromptSpecs();
    assert.equal(specs.length, 5);
    const labels = new Set();
    for (const s of specs) {
        assert.ok(s.key && s.label && typeof s.content === 'string' && s.content.trim().length > 0);
        assert.ok(!labels.has(s.label), `Duplicate label: ${s.label}`);
        labels.add(s.label);
    }
});

test('classifyPromptGroupKind and partitionPromptGroups distinguish builtin vs custom accurately', () => {
    const groups = [
        { id: 'g_custom_1', name: '我的自定义写作', type: 'simple', prompts: [] },
        { id: 'g_img_default', name: DEFAULT_IMAGE_PROMPT_GROUP_NAME, type: 'simple', prompts: [] },
        { id: 'g_img_legacy', name: LEGACY_IMAGE_PROMPT_GROUP_NAME, type: 'simple', prompts: [] },
        { id: 'g_img_renamed', name: '已改名的配图组', type: 'simple', builtinKey: BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN, prompts: [] },
        { id: 'g_img_bound', name: '自定义绑定的配图组', type: 'simple', prompts: [] },
        { id: 'g_voice_default', name: DEFAULT_VOICE_PROMPT_GROUP_NAME, type: 'simple', prompts: [] },
        { id: 'g_voice_bound', name: '自定义绑定的配音组', type: 'simple', prompts: [] },
        { id: 'g_module_default', name: DEFAULT_MODULE_PROMPT_GROUP_NAME, type: 'simple', prompts: [] },
        { id: 'g_module_bound', name: '自定义绑定的模块组', type: 'simple', prompts: [] },
        { id: 'g_preset_default', name: DEFAULT_IMAGE_PRESET_GROUP_NAME, type: IMAGE_GROUP_TYPE, prompts: [] },
        { id: 'g_preset_custom', name: '我的第二套画风组', type: IMAGE_GROUP_TYPE, prompts: [] },
    ];

    assert.equal(classifyPromptGroupKind(groups[0]).isBuiltin, false);
    assert.equal(classifyPromptGroupKind(groups[1]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN);
    assert.equal(classifyPromptGroupKind(groups[2]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN);
    assert.equal(classifyPromptGroupKind(groups[3]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PLAN);
    assert.equal(classifyPromptGroupKind(groups[5]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.VOICE_PLAN);
    assert.equal(classifyPromptGroupKind(groups[7]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE);
    assert.equal(classifyPromptGroupKind(groups[9]).builtinKey, BUILTIN_PROMPT_GROUP_KEYS.IMAGE_PRESET);
    assert.equal(classifyPromptGroupKind(groups[10]).isBuiltin, false);

    const { builtinGroups, customGroups, kindById } = partitionPromptGroups(groups, {
        imageBoundGroupIds: ['g_img_bound'],
        voiceBoundGroupIds: ['g_voice_bound'],
        moduleBoundGroupIds: ['g_module_bound'],
    });

    assert.deepEqual(
        builtinGroups.map(g => g.id),
        ['g_img_default', 'g_img_legacy', 'g_img_renamed', 'g_img_bound', 'g_voice_default', 'g_voice_bound', 'g_module_default', 'g_module_bound', 'g_preset_default'],
    );
    assert.deepEqual(customGroups.map(g => g.id), ['g_custom_1', 'g_preset_custom']);
    assert.equal(kindById.get('g_img_bound').builtinBadge, '配图');
    assert.equal(kindById.get('g_voice_bound').builtinBadge, '配音');
    assert.equal(kindById.get('g_module_bound').builtinBadge, '模块');
});

test('buildDefaultModulePromptSpecs returns 3 valid unique specs', () => {
    const specs = buildDefaultModulePromptSpecs();
    assert.equal(specs.length, 3);
    const labels = new Set();
    for (const s of specs) {
        assert.ok(s.key && s.label && typeof s.content === 'string' && s.content.trim().length > 0);
        assert.ok(!labels.has(s.label), `Duplicate label: ${s.label}`);
        labels.add(s.label);
    }
});

test('builtin modules registry provides 8 basic modules and partitions strictly by builtinKey', () => {
    const builtins = getBuiltinModules();
    assert.deepEqual(builtins.map(m => m.name), ['sum', 'item', 'msg', 'world', 'env', 'task', 'event', 'fog']);
    assert.equal(isBuiltinModule({ name: 'foo' }), false);
    assert.equal(isBuiltinModule({ name: 'env' }), false);
    assert.equal(isBuiltinModule({ name: 'env', builtinKey: 'env' }), true);
    assert.equal(isBuiltinModule({ name: 'bar', builtinKey: 'summary' }), true);
    const res = partitionModulesByOrigin([
        { name: 'custom_a' },
        { name: 'builtin_b', builtinKey: 'status' },
    ]);
    assert.equal(res.builtinModules.length, 1);
    assert.equal(res.customModules.length, 1);
});

console.log(`\nALL ${passed} PHASE 3 TESTS PASSED`);
