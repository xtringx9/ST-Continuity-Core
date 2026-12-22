// scripts/verify_phase7_builtins_and_nai_opts.mjs
// Phase 7 内置基础模块、内置模块提示词、模型纯本名、NAI V5 透明底开关单测（零 ST 依赖）

import assert from 'node:assert/strict';

import { NAI_MODELS } from '../src/config/imageConfigTemplate.js';
import { FISH_MODELS } from '../src/config/voiceConfigTemplate.js';
import { validateConfig, normalizeConfig } from '../src/config/moduleConfigTemplate.js';
import {
    applyTransparentBgTag,
    stripSimpleBgTags,
    buildNaiDirectPayload,
    buildNaiDirectInfillPayload,
    buildStNaiPayload,
} from '../src/services/image/naiPayload.js';
import { normalizeSlot } from '../src/services/image/imagePlanModel.js';
import { assembleSlotPromptCore } from '../src/services/image/promptAssemblerCore.js';
import {
    BUILTIN_PROMPT_GROUP_KEYS,
    DEFAULT_MODULE_PROMPT_GROUP_NAME,
    buildDefaultModulePromptSpecs,
    classifyPromptGroupKind,
} from '../src/builtins/prompts/index.js';
import { applyPreActionValues } from '../src/services/preActionCore.js';
import {
    getBuiltinModules,
    inspectBuiltinModulesStatus,
    mergeBuiltinModules,
} from '../src/builtins/modules/index.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('NAI_MODELS and FISH_MODELS display raw request model IDs', () => {
    assert.ok(NAI_MODELS.length > 0);
    for (const m of NAI_MODELS) {
        assert.equal(m.label, m.value, `NAI model label should match raw value: ${m.value}`);
    }
    assert.ok(FISH_MODELS.length > 0);
    for (const m of FISH_MODELS) {
        assert.equal(m.label, m.value, `FISH model label should match raw value: ${m.value}`);
    }
});

test('stripSimpleBgTags removes conflicting white/simple background tags cleanly', () => {
    assert.equal(
        stripSimpleBgTags('solo, portrait, close-up, simple background, looking at viewer'),
        'solo, portrait, close-up, looking at viewer',
    );
    assert.equal(
        stripSimpleBgTags('no humans, clothes, Simple White Background, flat lay'),
        'no humans, clothes, flat lay',
    );
    assert.equal(
        stripSimpleBgTags('1girl, white background, standing'),
        '1girl, standing',
    );
    assert.equal(stripSimpleBgTags(''), '');
});

test('applyTransparentBgTag injects once, gates on V5 when model is given, and deduplicates', () => {
    assert.equal(applyTransparentBgTag('1girl, solo', false), '1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, solo', true), 'transparent background, 1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, solo', true, 'nai-diffusion-5-full'), 'transparent background, 1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, solo', true, 'nai-diffusion-5-curated'), 'transparent background, 1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, solo', true, 'nai-diffusion-4-5-full'), '1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, solo', true, 'nai-diffusion-3'), '1girl, solo');
    assert.equal(applyTransparentBgTag('1girl, transparent background, solo', true, 'nai-diffusion-5-full'), '1girl, transparent background, solo');
    assert.equal(applyTransparentBgTag('1girl, Has Alpha, solo', true, 'nai-diffusion-5-full'), '1girl, Has Alpha, solo');
    assert.equal(applyTransparentBgTag('', true, 'nai-diffusion-5-full'), 'transparent background');
});

test('NAI payloads inject transparent background ONLY for V5 models across generate/infill/ST', () => {
    const v5On = buildNaiDirectPayload({
        model: 'nai-diffusion-5-full',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(v5On.parameters.params_version, 4);
    assert.equal(v5On.input, 'transparent background, 1girl, solo');
    assert.equal(v5On.parameters.v4_prompt.caption.base_caption, 'transparent background, 1girl, solo');

    const v5CuratedOn = buildNaiDirectPayload({
        model: 'nai-diffusion-5-curated',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(v5CuratedOn.input, 'transparent background, 1girl, solo');

    const v5Off = buildNaiDirectPayload({
        model: 'nai-diffusion-5-full',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: false,
    });
    assert.equal(v5Off.input, '1girl, solo');

    const v45On = buildNaiDirectPayload({
        model: 'nai-diffusion-4-5-full',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(v45On.input, '1girl, solo');

    const v3On = buildNaiDirectPayload({
        model: 'nai-diffusion-3',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(v3On.input, '1girl, solo');

    const infillV5FullOn = buildNaiDirectInfillPayload({
        model: 'nai-diffusion-5-full',
        prompt: '1girl, solo',
        image: 'AAAA',
        mask: 'BBBB',
        width: 512,
        height: 512,
        seed: 42,
        transparentBg: true,
    });
    assert.equal(infillV5FullOn.input, 'transparent background, 1girl, solo');

    // V5 Curated 局部重绘实际路由到 V4.5 Curated Inpainting，不应注入透明底词
    const infillV5CuratedOn = buildNaiDirectInfillPayload({
        model: 'nai-diffusion-5-curated',
        prompt: '1girl, solo',
        image: 'AAAA',
        mask: 'BBBB',
        width: 512,
        height: 512,
        seed: 42,
        transparentBg: true,
    });
    assert.equal(infillV5CuratedOn.model, 'nai-diffusion-4-5-curated-inpainting');
    assert.equal(infillV5CuratedOn.input, '1girl, solo');

    const stV5On = buildStNaiPayload({
        model: 'nai-diffusion-5-full',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(stV5On.prompt, 'transparent background, 1girl, solo');

    const stV45On = buildStNaiPayload({
        model: 'nai-diffusion-4-5-full',
        prompt: '1girl, solo',
        seed: 42,
        transparentBg: true,
    });
    assert.equal(stV45On.prompt, '1girl, solo');
});

test('normalizeSlot and assembleSlotPromptCore preserve transparentBg and gate preview on V5', () => {
    const slotOff = normalizeSlot({ slotId: 's1', prompt: { scene: '1girl, solo' } });
    assert.equal('transparentBg' in slotOff.prompt, false);

    const slotOn = normalizeSlot({ slotId: 's2', prompt: { scene: '1girl, solo', transparentBg: true } });
    assert.equal(slotOn.prompt.transparentBg, true);

    const assembledV5 = assembleSlotPromptCore(slotOn, { imageConfig: { nai: { model: 'nai-diffusion-5-full', defaultSize: '832x1216' } } });
    assert.equal(assembledV5.request.transparentBg, true);
    assert.equal(assembledV5.preview.transparentBg, true);
    assert.equal(assembledV5.preview.positive, 'transparent background, 1girl, solo');

    const assembledV45 = assembleSlotPromptCore(slotOn, { imageConfig: { nai: { model: 'nai-diffusion-4-5-full', defaultSize: '832x1216' } } });
    assert.equal(assembledV45.request.transparentBg, true);
    assert.equal(assembledV45.preview.transparentBg, false);
    assert.equal(assembledV45.preview.positive, '1girl, solo');

    const assembledOff = assembleSlotPromptCore(slotOff, { imageConfig: { nai: { model: 'nai-diffusion-5-full', defaultSize: '832x1216' } } });
    assert.equal('transparentBg' in assembledOff.request, false);
    assert.equal(assembledOff.preview.positive, '1girl, solo');
});

test('builtin module prompts have 3 clean specs, no UpdateVariable, and working preAction', () => {
    const specs = buildDefaultModulePromptSpecs();
    assert.equal(specs.length, 3);
    assert.deepEqual(specs.map(s => s.key), ['update', 'fixAll', 'fixSingle']);

    const updateSpec = specs[0];
    assert.ok(!updateSpec.content.includes('UpdateVariable'));
    assert.ok(updateSpec.content.includes('<module_update>'));
    assert.ok(updateSpec.content.includes('## 归档思考'));

    for (const s of [specs[1], specs[2]]) {
        assert.ok(s.content.includes('{{ccore_module::data::diff::current}}'));
        assert.ok(s.content.includes('{{ccore_input}}'));
        assert.equal(s.preAction?.type, 'prompt_input');
        assert.equal(s.preAction?.fields?.[0]?.required, true);
        const expanded = applyPreActionValues(s.content, s.preAction, { input: '时间写错了' });
        assert.ok(expanded.includes('时间写错了'));
        assert.ok(!expanded.includes('{{ccore_input}}'));
    }

    assert.equal(
        classifyPromptGroupKind({ id: 'g1', name: DEFAULT_MODULE_PROMPT_GROUP_NAME, type: 'simple' }).builtinKey,
        BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE,
    );
    assert.equal(
        classifyPromptGroupKind({ id: 'g2', name: '我的模块组', type: 'simple' }, { moduleBoundGroupIds: ['g2'] }).builtinKey,
        BUILTIN_PROMPT_GROUP_KEYS.MODULE_UPDATE,
    );
});

test('builtin basic modules pass validateConfig, preserve builtinKey on normalizeConfig, and merge safely', () => {
    const expectedOrder = ['sum', 'item', 'msg', 'world', 'env', 'task', 'event', 'fog'];
    const builtins = getBuiltinModules();
    assert.deepEqual(builtins.map(m => m.name), expectedOrder);

    // 确保 getBuiltinModules 返回深拷贝
    builtins[0].variables[0].displayName = 'MUTATED';
    assert.notEqual(getBuiltinModules()[0].variables[0].displayName, 'MUTATED');

    const freshBuiltins = getBuiltinModules();
    const validation = validateConfig({ modules: freshBuiltins });
    assert.equal(validation.isValid, true, `Validation errors: ${validation.errors.join(', ')}`);
    assert.deepEqual(validation.warnings, []);

    const normalized = normalizeConfig({ modules: freshBuiltins });
    assert.deepEqual(
        normalized.modules.map(m => m.builtinKey),
        expectedOrder,
    );

    const existing = [
        { name: 'env', displayName: '自定义环境', builtinKey: 'env', order: 0, variables: [] },
        { name: 'my_custom', displayName: '自定义', order: 1, variables: [] },
    ];
    const status = inspectBuiltinModulesStatus(existing);
    assert.equal(status.totalCount, 8);
    assert.equal(status.existingCount, 1);
    assert.equal(status.missingCount, 7);
    assert.deepEqual(status.existingNames, ['env']);

    const skipRes = mergeBuiltinModules(existing, { overwriteExisting: false });
    assert.equal(skipRes.addedCount, 7);
    assert.equal(skipRes.updatedCount, 0);
    assert.equal(skipRes.skippedCount, 1);
    assert.equal(skipRes.modules[0].displayName, '自定义环境');
    assert.equal(skipRes.modules.length, 9);
    assert.equal(existing.length, 2); // 不修改原数组

    const overwriteRes = mergeBuiltinModules(existing, { overwriteExisting: true });
    assert.equal(overwriteRes.addedCount, 7);
    assert.equal(overwriteRes.updatedCount, 1);
    assert.equal(overwriteRes.skippedCount, 0);
    assert.equal(overwriteRes.modules[0].displayName, '环境信息');
    assert.equal(overwriteRes.modules[1].name, 'my_custom');
    assert.equal(overwriteRes.modules.length, 9);
    assert.deepEqual(overwriteRes.modules.map(m => m.order), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

console.log(`\nALL ${passed} PHASE 7 TESTS PASSED`);
