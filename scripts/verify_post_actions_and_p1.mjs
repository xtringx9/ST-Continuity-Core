// scripts/verify_post_actions_and_p1.mjs
// 零 ST 依赖验证：后置动作纯核心逻辑（哈希信任、导入净化、按 slotId 覆盖合并）
// 以及自定义生成器 moduleContext 规范化与旧配置向后兼容。

import assert from 'node:assert/strict';
import {
    POST_ACTION_TYPES,
    computeActionCodeHash,
    normalizePromptPostAction,
    isDefaultPostAction,
    normalizePostActionScript,
    normalizePostActionStore,
    isPostActionScriptTrusted,
    sanitizeImportedPostActions,
    mergeImagePlansBySlotIdCore,
} from '../src/services/postActionCore.js';
import {
    normalizeGeneratorModuleContext,
    normalizeGeneratorConfig,
} from '../src/config/generatorConfigTemplate.js';
import { normalizeConfig } from '../src/config/moduleConfigTemplate.js';
import { generatePromptLibraryChangesSummary } from '../src/features/module-editor/PromptLibraryChangesSummary.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('normalizePromptPostAction defaults and type/writeMode clamping', () => {
    const def = normalizePromptPostAction(null);
    assert.deepEqual(def, {
        type: 'follow',
        targetGenerator: '',
        writeMode: 'append',
        confirmBeforeApply: false,
        actionId: '',
    });
    assert.equal(isDefaultPostAction(def), true);

    const invalidType = normalizePromptPostAction({ type: 'unknown_type', writeMode: 'overwrite' });
    assert.equal(invalidType.type, 'follow');
    assert.equal(invalidType.writeMode, 'overwrite');
    assert.equal(isDefaultPostAction(invalidType), true);

    const saveGen = normalizePromptPostAction({
        type: 'save_generator',
        targetGenerator: '  notes  ',
        writeMode: 'overwrite',
        confirmBeforeApply: 1,
    });
    assert.equal(saveGen.type, 'save_generator');
    assert.equal(saveGen.targetGenerator, 'notes');
    assert.equal(saveGen.writeMode, 'overwrite');
    assert.equal(saveGen.confirmBeforeApply, true);
    assert.equal(isDefaultPostAction(saveGen), false);

    const imgMergeReplace = normalizePromptPostAction({
        type: 'image_plan_merge',
        writeMode: 'replace_by_id',
    });
    assert.equal(imgMergeReplace.writeMode, 'replace_by_id');

    const imgMergeFallback = normalizePromptPostAction({
        type: 'image_plan_merge',
        writeMode: 'overwrite',
    });
    assert.equal(imgMergeFallback.writeMode, 'append');

    assert.ok(POST_ACTION_TYPES.includes('custom_script'));
});

test('computeActionCodeHash determinism and CRLF/LF normalization', () => {
    const lf = 'const x = 1;\nreturn "ok";';
    const crlf = 'const x = 1;\r\nreturn "ok";';
    const h1 = computeActionCodeHash(lf);
    const h2 = computeActionCodeHash(crlf);
    const h3 = computeActionCodeHash('const x = 2;\nreturn "ok";');
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);
    assert.match(h1, /^fnv:\d+:[0-9a-f]{16}$/);
});

test('normalizePostActionScript & isPostActionScriptTrusted invalidate on code change', () => {
    const code = 'return ctx.text.trim();';
    const hash = computeActionCodeHash(code);
    const trustedObj = normalizePostActionScript({
        id: 'pa_test_1',
        name: 'Trim helper',
        code,
        trusted: true,
        trustedHash: hash,
    });
    assert.equal(trustedObj.trusted, true);
    assert.equal(trustedObj.trustedHash, hash);
    assert.equal(isPostActionScriptTrusted(trustedObj), true);

    const tampered = { ...trustedObj, code: 'return "tampered";' };
    assert.equal(isPostActionScriptTrusted(tampered), false);

    const normalizedTampered = normalizePostActionScript(tampered);
    assert.equal(normalizedTampered.trusted, false);
    assert.equal(normalizedTampered.trustedHash, '');

    const emptyCode = normalizePostActionScript({
        id: 'pa_empty',
        name: 'Empty',
        code: '   ',
        trusted: true,
        trustedHash: computeActionCodeHash('   '),
    });
    assert.equal(emptyCode.trusted, false);
    assert.equal(isPostActionScriptTrusted(emptyCode), false);
});

test('sanitizeImportedPostActions forces untrusted even with valid hash', () => {
    const code = 'ctx.toast("hello");';
    const validHash = computeActionCodeHash(code);
    const imported = sanitizeImportedPostActions([
        { id: 'pa_imp_1', name: 'Imported A', code, trusted: true, trustedHash: validHash },
        { id: 'pa_imp_1', name: 'Imported Dup', code, trusted: true, trustedHash: validHash },
        null,
    ]);
    assert.equal(imported.length, 2);
    assert.equal(imported[0].trusted, false);
    assert.equal(imported[0].trustedHash, '');
    assert.equal(isPostActionScriptTrusted(imported[0]), false);
    assert.equal(imported[1].trusted, false);
    assert.notEqual(imported[0].id, imported[1].id);

    const store = normalizePostActionStore({ actions: [imported[0], imported[0]] });
    assert.equal(store.actions.length, 1);
});

test('mergeImagePlansBySlotIdCore preserves images/activeImageId/migratedFrom and appends new slotIds', () => {
    const targetPlan = {
        text: '',
        slots: [
            {
                slotId: 's1',
                anchor: { quote: 'Alice opened the door.', para: 0, occurrence: 0, at: 'after' },
                prompt: {
                    scene: 'indoors, hallway',
                    size: '832x1216',
                    characters: [{ label: 'Alice', prompt: '1girl, Academy Uniform', uc: '' }],
                },
                images: [{ imageId: 'img_1', path: 'ccore_images/alice_01.png', createdAt: 100 }],
                activeImageId: 'img_1',
                migratedFrom: { source: 'chatu8', rawPrompt: 'legacy prompt A', remappedAt: 200 },
            },
            {
                slotId: 's2',
                anchor: { quote: 'Bob waved from the window.', para: 1, occurrence: 0, at: 'after' },
                prompt: {
                    scene: 'window, sunlight',
                    size: '832x1216',
                    characters: [{ label: 'Bob', prompt: '1boy', uc: '' }],
                },
                images: [{ imageId: 'img_2', path: 'ccore_images/bob_01.png', createdAt: 110 }],
                activeImageId: 'img_2',
            },
        ],
    };

    const sourcePlan = {
        text: '',
        slots: [
            {
                slotId: 's1',
                anchor: { quote: 'New anchor should not overwrite existing', para: 9, occurrence: 0, at: 'after' },
                prompt: {
                    scene: 'indoors, library, sunset',
                    size: '1216x832',
                    characters: [{ label: 'Alice', prompt: '1girl, Academy Uniform, smiling', uc: 'blurry' }],
                },
            },
            {
                slotId: 's3',
                anchor: { quote: 'Both walked into the courtyard.', para: 2, occurrence: 0, at: 'after' },
                prompt: {
                    scene: 'outdoors, courtyard',
                    size: '832x1216',
                    characters: [
                        { label: 'Alice', prompt: '1girl', uc: '' },
                        { label: 'Bob', prompt: '1boy', uc: '' },
                    ],
                },
            },
        ],
    };

    const res = mergeImagePlansBySlotIdCore(targetPlan, sourcePlan);
    assert.equal(res.updatedCount, 1);
    assert.equal(res.addedCount, 1);
    assert.equal(res.plan.slots.length, 3);

    const s1 = res.plan.slots.find((s) => s.slotId === 's1');
    assert.equal(s1.prompt.scene, 'indoors, library, sunset');
    assert.equal(s1.prompt.size, '1216x832');
    assert.equal(s1.anchor.quote, 'Alice opened the door.');
    assert.equal(s1.images.length, 1);
    assert.equal(s1.images[0].path, 'ccore_images/alice_01.png');
    assert.equal(s1.activeImageId, 'img_1');
    assert.equal(s1.migratedFrom.rawPrompt, 'legacy prompt A');

    const s2 = res.plan.slots.find((s) => s.slotId === 's2');
    assert.equal(s2.prompt.scene, 'window, sunlight');
    assert.equal(s2.activeImageId, 'img_2');

    const s3 = res.plan.slots.find((s) => s.slotId === 's3');
    assert.ok(s3);
    assert.equal(s3.prompt.scene, 'outdoors, courtyard');
    assert.match(res.plan.text, /<ccore_image>/);
});

test('normalizeGeneratorModuleContext defaults, deduplication, and legacy generator compatibility', () => {
    const def = normalizeGeneratorModuleContext(undefined);
    assert.deepEqual(def, {
        moduleFilterMode: 'all',
        selectedModules: [],
        suppressModulePrompt: false,
        injectInRaw: false,
    });

    const invalid = normalizeGeneratorModuleContext({
        moduleFilterMode: 'bogus',
        selectedModules: [' state ', 'items', 'state', '', null],
        suppressModulePrompt: 1,
        injectInRaw: 'yes',
    });
    assert.equal(invalid.moduleFilterMode, 'all');
    assert.deepEqual(invalid.selectedModules, ['state', 'items']);
    assert.equal(invalid.suppressModulePrompt, true);
    assert.equal(invalid.injectInRaw, true);

    const cfg = normalizeGeneratorConfig({
        generators: [
            { id: 1, name: 'legacy_diary', displayName: 'Diary', enabled: true, prompts: [] },
        ],
    });
    assert.equal(cfg.generators.length, 1);
    assert.deepEqual(cfg.generators[0].moduleContext, {
        moduleFilterMode: 'all',
        selectedModules: [],
        suppressModulePrompt: false,
        injectInRaw: false,
    });
});

test('PromptLibraryChangesSummary detects postAction add/modify/remove and treats follow as default', () => {
    const baseLib = {
        groups: [{
            id: 'g1',
            name: 'General',
            type: 'simple',
            role: 'user',
            prompts: [{ id: 'p1', label: 'Summarize', content: 'Hello', tags: [], role: '' }],
        }],
    };
    const followLib = {
        groups: [{
            id: 'g1',
            name: 'General',
            type: 'simple',
            role: 'user',
            prompts: [{ id: 'p1', label: 'Summarize', content: 'Hello', tags: [], role: '', postAction: { type: 'follow' } }],
        }],
    };
    const followDiff = generatePromptLibraryChangesSummary(baseLib, followLib);
    assert.equal(followDiff.hasChanges, false);

    const addedLib = {
        groups: [{
            id: 'g1',
            name: 'General',
            type: 'simple',
            role: 'user',
            prompts: [{
                id: 'p1',
                label: 'Summarize',
                content: 'Hello',
                tags: [],
                role: '',
                postAction: { type: 'save_generator', targetGenerator: 'notes', writeMode: 'overwrite', confirmBeforeApply: true, actionId: '' },
            }],
        }],
    };
    const addDiff = generatePromptLibraryChangesSummary(baseLib, addedLib);
    assert.equal(addDiff.hasChanges, true);
    assert.match(addDiff.html, /返回后动作/);
    assert.match(addDiff.html, /notes/);

    const modLib = {
        groups: [{
            id: 'g1',
            name: 'General',
            type: 'simple',
            role: 'user',
            prompts: [{
                id: 'p1',
                label: 'Summarize',
                content: 'Hello',
                tags: [],
                role: '',
                postAction: { type: 'image_plan_merge', targetGenerator: '', writeMode: 'replace_by_id', confirmBeforeApply: false, actionId: '' },
            }],
        }],
    };
    const modDiff = generatePromptLibraryChangesSummary(addedLib, modLib);
    assert.equal(modDiff.hasChanges, true);
    assert.match(modDiff.html, /按槽位 ID 覆盖/);

    const removedDiff = generatePromptLibraryChangesSummary(modLib, baseLib);
    assert.equal(removedDiff.hasChanges, true);
});

test('moduleConfigTemplate.normalizeConfig defaults enabled to true and preserves explicit false', () => {
    const legacy = normalizeConfig({ modules: [], globalSettings: {} });
    assert.equal(legacy.enabled, true);

    const disabled = normalizeConfig({ enabled: false, modules: [], globalSettings: {} });
    assert.equal(disabled.enabled, false);
});

console.log(`ALL ${passed} TESTS PASSED`);
