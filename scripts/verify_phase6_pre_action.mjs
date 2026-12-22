// scripts/verify_phase6_pre_action.mjs
// Phase 6 提示词「发送前动作（用户输入槽位）」纯核心与集成单测（零 ST 依赖）

import assert from 'node:assert/strict';

import {
    sanitizePreActionFieldKey,
    createDefaultPreActionField,
    normalizePromptPreAction,
    isDefaultPreAction,
    hasActivePreAction,
    getFieldPlaceholderToken,
    getPreActionPlaceholderHints,
    extractPreActionPlaceholders,
    validatePreActionValues,
    applyPreActionValues,
    formatPreActionSummary,
} from '../src/services/preActionCore.js';
import {
    buildDefaultImagePromptSpecs,
    buildDefaultVoicePromptSpecs,
} from '../src/builtins/prompts/index.js';
import { expandSlotEditPrompt } from '../src/services/image/imagePlanPromptCore.js';
import { expandVoiceSlotEditPrompt } from '../src/services/voice/voicePlanPromptCore.js';
import { generatePromptLibraryChangesSummary } from '../src/features/module-editor/PromptLibraryChangesSummary.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('normalizePromptPreAction defaults, key sanitization, duplicate disambiguation, and select options', () => {
    assert.equal(isDefaultPreAction(null), true);
    assert.equal(isDefaultPreAction({ type: 'none' }), true);
    assert.equal(sanitizePreActionFieldKey('  bad key!@# ', 0), 'badkey');
    assert.equal(sanitizePreActionFieldKey('***', 1), 'field_2');

    const emptyEnabled = normalizePromptPreAction({ type: 'prompt_input', fields: [] });
    assert.equal(emptyEnabled.type, 'prompt_input');
    assert.equal(emptyEnabled.fallbackPlacement, 'prepend');
    assert.equal(emptyEnabled.fields.length, 1);
    assert.equal(emptyEnabled.fields[0].key, 'input');

    const dedup = normalizePromptPreAction({
        type: 'prompt_input',
        fallbackPlacement: 'append',
        fields: [
            { key: 'mood', label: '氛围', type: 'select', options: '雨夜, 晴朗，雨夜\n黄昏' },
            { key: 'mood', label: '次氛围', type: 'text' },
        ],
    });
    assert.equal(dedup.fallbackPlacement, 'append');
    assert.deepEqual(dedup.fields.map(f => f.key), ['mood', 'mood_2']);
    assert.deepEqual(dedup.fields[0].options, ['雨夜', '晴朗', '黄昏']);
    assert.equal(dedup.fields[1].options.length, 0);
    assert.equal(formatPreActionSummary(dedup), '发送前输入（2 个字段：氛围、次氛围）');
});

test('single-text {{ccore_input}} replacement handles $& special chars and empty optional cleanup', () => {
    const pre = normalizePromptPreAction({
        type: 'prompt_input',
        fields: [createDefaultPreActionField(0)],
    });
    assert.equal(getFieldPlaceholderToken(pre.fields[0], 0), '{{ccore_input}}');
    const tpl = '【要求】\n{{ccore_input}}\n\n\n\n正文开始';
    const out = applyPreActionValues(tpl, pre, { input: '价格 $& 和 $1 保持原样' });
    assert.equal(out, '【要求】\n价格 $& 和 $1 保持原样\n\n正文开始');

    const emptyOut = applyPreActionValues(tpl, pre, { input: '' });
    assert.ok(!emptyOut.includes('{{ccore_input}}'));
    assert.ok(!emptyOut.includes('\n\n\n'));
});

test('multi-field replacement with defaultValue and mixed placed/unplaced fields', () => {
    const pre = normalizePromptPreAction({
        type: 'prompt_input',
        fallbackPlacement: 'append',
        fields: [
            { key: 'role', label: '角色', type: 'text', defaultValue: '旅人' },
            { key: 'scene', label: '场景', type: 'text' },
            { key: 'extra', label: '附加约束', type: 'textarea' },
        ],
    });
    assert.deepEqual(
        getPreActionPlaceholderHints(pre).map(h => h.token),
        ['{{ccore_input::role}}', '{{ccore_input::scene}}', '{{ccore_input::extra}}'],
    );
    const tpl = '主角：{{ccore_input::role}}；地点：{{ccore_input::scene}}';
    assert.deepEqual(extractPreActionPlaceholders(tpl), ['role', 'scene']);

    const out = applyPreActionValues(tpl, pre, { scene: '港口', extra: '黄昏逆光' });
    assert.equal(out, '主角：旅人；地点：港口\n\n【附加约束】\n黄昏逆光');
});

test('fallbackPlacement modes prepend, append, placeholder_only', () => {
    const baseTpl = '原始模板内容';
    const vals = { input: '用户追加要求' };

    const prePrepend = { type: 'prompt_input', fallbackPlacement: 'prepend', fields: [{ key: 'input', label: '要求' }] };
    assert.equal(applyPreActionValues(baseTpl, prePrepend, vals), '【要求】\n用户追加要求\n\n原始模板内容');

    const preAppend = { type: 'prompt_input', fallbackPlacement: 'append', fields: [{ key: 'input', label: '要求' }] };
    assert.equal(applyPreActionValues(baseTpl, preAppend, vals), '原始模板内容\n\n【要求】\n用户追加要求');

    const preOnly = { type: 'prompt_input', fallbackPlacement: 'placeholder_only', fields: [{ key: 'input', label: '要求' }] };
    assert.equal(applyPreActionValues(baseTpl, preOnly, vals), '原始模板内容');
});

test('validatePreActionValues enforces required fields cleanly', () => {
    const pre = {
        type: 'prompt_input',
        fields: [
            { key: 'a', label: '目标', required: true },
            { key: 'b', label: '备注', required: false },
            { key: 'c', label: '语种', required: true, defaultValue: '中文' },
        ],
    };
    const r1 = validatePreActionValues(pre, { a: '   ' });
    assert.equal(r1.ok, false);
    assert.deepEqual(r1.missing, [{ key: 'a', label: '目标' }]);

    const r2 = validatePreActionValues(pre, { a: '重写结尾' });
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.missing, []);
});

test('builtin interactive prompt specs carry preAction and expand cleanly; slot edit supports {{ccore_input}}', () => {
    const imgSpecs = buildDefaultImagePromptSpecs('832x1216');
    const sup = imgSpecs.find(s => s.key === 'supplement');
    assert.ok(sup && hasActivePreAction(sup));
    assert.ok(sup.content.startsWith('【补充要求】'));
    assert.ok(sup.content.includes('{{ccore_input}}'));
    const supExpanded = applyPreActionValues(sup.content, sup.preAction, { input: '增加一张窗边远景' });
    assert.ok(supExpanded.includes('增加一张窗边远景'));
    assert.ok(!supExpanded.includes('{{ccore_input}}'));

    const voiceSpecs = buildDefaultVoicePromptSpecs();
    for (const key of ['optimize', 'pronunciation']) {
        const spec = voiceSpecs.find(s => s.key === key);
        assert.ok(spec && hasActivePreAction(spec), `Missing preAction on voice spec ${key}`);
        const expanded = applyPreActionValues(spec.content, spec.preAction, { input: '整体语速更轻柔' });
        assert.ok(expanded.includes('整体语速更轻柔'));
        assert.ok(!expanded.includes('{{ccore_input}}'));
    }

    const imgSlotOut = expandSlotEditPrompt('需求：{{ccore_input}}\n槽位：{{ccore_image::slot}}', {
        userRequest: '改成雨夜街景',
        currentSlotText: '[scene|tags:day]',
    });
    assert.ok(imgSlotOut.includes('改成雨夜街景'));
    assert.ok(!imgSlotOut.includes('{{ccore_input}}'));

    const voiceSlotOut = expandVoiceSlotEditPrompt('需求：{{ccore_input}}\n槽位：{{ccore_voice::slot}}', {
        userRequest: '加入轻微叹气',
        currentSlotText: '[line|id:v1]',
    });
    assert.ok(voiceSlotOut.includes('加入轻微叹气'));
    assert.ok(!voiceSlotOut.includes('{{ccore_input}}'));
});

test('generatePromptLibraryChangesSummary detects preAction add/modify/remove', () => {
    const orig = {
        groups: [{
            id: 'g1', name: '测试组', type: 'simple', role: 'user',
            prompts: [{ id: 'p1', label: '条目A', content: 'hi', tags: [] }],
        }],
    };
    const added = {
        groups: [{
            id: 'g1', name: '测试组', type: 'simple', role: 'user',
            prompts: [{
                id: 'p1', label: '条目A', content: 'hi', tags: [],
                preAction: { type: 'prompt_input', fields: [{ key: 'input', label: '要求' }] },
            }],
        }],
    };
    const diffAdd = generatePromptLibraryChangesSummary(orig, added);
    assert.equal(diffAdd.hasChanges, true);
    assert.ok(diffAdd.html.includes('发送前动作'));
    assert.ok(diffAdd.html.includes('发送前输入（要求）'));

    const removed = {
        groups: [{
            id: 'g1', name: '测试组', type: 'simple', role: 'user',
            prompts: [{ id: 'p1', label: '条目A', content: 'hi', tags: [] }],
        }],
    };
    const diffSame = generatePromptLibraryChangesSummary(orig, removed);
    assert.equal(diffSame.hasChanges, false);
});

console.log(`\nALL ${passed} PHASE 6 TESTS PASSED`);
