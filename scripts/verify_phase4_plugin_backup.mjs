// scripts/verify_phase4_plugin_backup.mjs
// Phase 4 全插件配置导出/导入纯单测（零 ST 依赖）

import assert from 'node:assert/strict';

import {
    PLUGIN_BACKUP_FORMAT,
    sanitizePluginBackupSnapshot,
    buildPluginBackupEnvelope,
    validatePluginBackupEnvelope,
    mergePluginBackupSection,
    computePluginBackupDiffSummary,
} from '../src/services/pluginBackupCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

function makeSampleSections() {
    return {
        extensionConfig: {
            enabled: true,
            server: { url: 'http://my-private-server:9999' },
            stFeatureEnhance: {
                apiManager: {
                    enabled: true,
                    profiles: [{ id: 'p1', name: 'Private', apiurl: 'https://api.example.com', secretId: 'sec_1' }],
                    selectedProfileId: 'p1',
                },
            },
        },
        moduleConfig: {
            globalSettings: { contentRemainLayers: 6 },
            async: { customApi: { key: 'sk-mod', secretId: '', apiurl: 'https://mod.example.com', max_tokens: 4096 } },
            modules: [{ id: 'm1', name: 'mod_local', displayName: '本地模块' }],
        },
        asyncConfig: {
            customApi: { key: 'sk-async', secretId: 'sec_async', apiurl: 'https://async.example.com', max_tokens: 2048 },
            scopes: {
                images: { overrides: { customApi: { key: 'sk-scope', apiurl: 'https://scope.example.com' } } },
            },
        },
        generatorConfig: {
            generators: [{ id: 'g1', name: 'extra_1', customApi: { key: 'sk-gen', apiurl: 'https://gen.example.com' } }],
        },
        imageConfig: {
            nai: {
                apiKey: 'nai-secret-key',
                endpoint: 'https://nai.example.com',
                endpointPresets: [{ id: 'ep1', name: 'P1', endpoint: 'https://nai.example.com', apiKey: 'nai-p1' }],
                activeEndpointPresetId: 'ep1',
                defaultSize: '832x1216',
            },
            async: { customApi: { key: 'sk-img', apiurl: 'https://img.example.com' } },
        },
        voiceConfig: {
            fish: {
                apiKey: 'fish-secret',
                endpoint: 'https://fish.example.com',
                endpointPresets: [{ id: 'fp1', name: 'F1', endpoint: 'https://fish.example.com', apiKey: 'fish-p1' }],
                activeEndpointPresetId: 'fp1',
                referenceId: 'ref_keep_me',
            },
            gptsovits: { endpoint: 'http://127.0.0.1:9880' },
            nestedMisc: { token: 'tok-xyz', password: 'pw-xyz', secret: 's-xyz', max_tokens: 1024 },
        },
        promptLibrary: {
            schemaVersion: 1,
            groups: [
                {
                    id: 'pg_1',
                    name: '组1',
                    type: 'simple',
                    prompts: [{ id: 'p_1', label: '条目1', content: 'hello', postAction: { type: 'none', trusted: true, trustedHash: 'abc' } }],
                    postActions: [{ id: 'pa_1', name: '脚本1', code: 'return 1;', trusted: true, trustedHash: 'deadbeef' }],
                },
            ],
        },
        characters: {
            schemaVersion: 1,
            characters: [{ id: 'char_local', name: 'RoleLocal', kind: 'main' }],
            bindings: { cardDefaults: { 'CardA.png': ['char_local'] }, chatOverrides: {} },
        },
        voiceProfiles: {
            schemaVersion: 1,
            voices: [{ id: 'v_local', name: 'RoleLocal', fish: { referenceId: 'ref_123' } }],
            bindings: { cardDefaults: {}, chatOverrides: {} },
        },
    };
}

test('default export strips secrets while preserving max_tokens and referenceId', () => {
    const sample = makeSampleSections();
    const env = buildPluginBackupEnvelope(sample, { includeSecrets: false, pluginVersion: '1.2.3' });
    assert.equal(env.format, PLUGIN_BACKUP_FORMAT);
    assert.equal(env.includeSecrets, false);
    assert.ok(env.strippedSecretCount > 10);

    assert.equal(env.sections.extensionConfig.server.url, '');
    assert.deepEqual(env.sections.extensionConfig.stFeatureEnhance.apiManager.profiles, []);
    assert.equal(env.sections.extensionConfig.stFeatureEnhance.apiManager.selectedProfileId, '');
    assert.equal(env.sections.imageConfig.nai.apiKey, '');
    assert.equal(env.sections.imageConfig.nai.endpoint, '');
    assert.deepEqual(env.sections.imageConfig.nai.endpointPresets, []);
    assert.equal(env.sections.imageConfig.nai.activeEndpointPresetId, '');
    assert.equal(env.sections.imageConfig.nai.defaultSize, '832x1216');
    assert.equal(env.sections.voiceConfig.fish.apiKey, '');
    assert.equal(env.sections.voiceConfig.fish.endpoint, '');
    assert.equal(env.sections.voiceConfig.fish.referenceId, 'ref_keep_me');
    assert.equal(env.sections.voiceConfig.gptsovits.endpoint, '');
    assert.equal(env.sections.voiceConfig.nestedMisc.token, '');
    assert.equal(env.sections.voiceConfig.nestedMisc.password, '');
    assert.equal(env.sections.voiceConfig.nestedMisc.secret, '');
    assert.equal(env.sections.voiceConfig.nestedMisc.max_tokens, 1024);
    assert.equal(env.sections.moduleConfig.async.customApi.key, '');
    assert.equal(env.sections.moduleConfig.async.customApi.max_tokens, 4096);
    assert.equal(env.sections.asyncConfig.customApi.secretId, '');
    assert.equal(env.sections.asyncConfig.scopes.images.overrides.customApi.key, '');
    assert.equal(env.sections.generatorConfig.generators[0].customApi.key, '');
    // Original object untouched
    assert.equal(sample.imageConfig.nai.apiKey, 'nai-secret-key');
});

test('includeSecrets=true preserves all secrets and reports 0 stripped', () => {
    const sample = makeSampleSections();
    const env = buildPluginBackupEnvelope(sample, { includeSecrets: true });
    assert.equal(env.includeSecrets, true);
    assert.equal(env.strippedSecretCount, 0);
    assert.equal(env.sections.imageConfig.nai.apiKey, 'nai-secret-key');
    assert.equal(env.sections.voiceConfig.fish.apiKey, 'fish-secret');
    assert.equal(env.sections.extensionConfig.stFeatureEnhance.apiManager.profiles.length, 1);
});

test('validatePluginBackupEnvelope rejects bad data and accepts valid bundle', () => {
    assert.equal(validatePluginBackupEnvelope(null).valid, false);
    assert.equal(validatePluginBackupEnvelope({ format: 'wrong', sections: {} }).valid, false);
    assert.equal(validatePluginBackupEnvelope({ format: PLUGIN_BACKUP_FORMAT, sections: {} }).valid, false);

    const env = buildPluginBackupEnvelope(makeSampleSections(), { selectedSectionIds: ['imageConfig', 'promptLibrary'] });
    const res = validatePluginBackupEnvelope(env);
    assert.equal(res.valid, true);
    assert.deepEqual(res.presentSectionIds, ['imageConfig', 'promptLibrary']);
});

test('merge mode retains local entries, sanitizes imported scripts, and preserves local secrets', () => {
    const local = makeSampleSections();
    const incoming = buildPluginBackupEnvelope({
        moduleConfig: {
            globalSettings: { contentRemainLayers: 10 },
            modules: [{ id: 'm2', name: 'mod_new', displayName: '新模块' }],
        },
        promptLibrary: {
            schemaVersion: 1,
            groups: [
                {
                    id: 'pg_1',
                    name: '组1',
                    type: 'simple',
                    prompts: [{ id: 'p_2', label: '新增条目', content: 'world', postAction: { type: 'script', trusted: true, trustedHash: 'fake' } }],
                    postActions: [{ id: 'pa_2', name: '危险脚本', code: 'alert(1)', trusted: true, trustedHash: 'fake' }],
                },
                { id: 'pg_new', name: '新组', type: 'simple', prompts: [] },
            ],
        },
        imageConfig: {
            nai: { apiKey: '', endpoint: '', endpointPresets: [], defaultSize: '1216x832' },
            async: { customApi: { key: '', apiurl: '' } },
        },
    }, { includeSecrets: false }).sections;

    const mergedMod = mergePluginBackupSection('moduleConfig', local.moduleConfig, incoming.moduleConfig, { mode: 'merge', preserveLocalSecrets: true });
    assert.equal(mergedMod.modules.length, 2);
    assert.equal(mergedMod.globalSettings.contentRemainLayers, 10);

    const mergedLib = mergePluginBackupSection('promptLibrary', local.promptLibrary, incoming.promptLibrary, { mode: 'merge', preserveLocalSecrets: true });
    assert.equal(mergedLib.groups.length, 2);
    const pg1 = mergedLib.groups.find(g => g.id === 'pg_1');
    assert.equal(pg1.prompts.length, 2);
    assert.equal(pg1.prompts.find(p => p.id === 'p_2').postAction.trusted, undefined);
    assert.equal(pg1.postActions.find(a => a.id === 'pa_2').trusted, false);
    assert.equal(pg1.postActions.find(a => a.id === 'pa_2').trustedHash, '');

    const mergedImg = mergePluginBackupSection('imageConfig', local.imageConfig, incoming.imageConfig, { mode: 'merge', preserveLocalSecrets: true });
    assert.equal(mergedImg.nai.defaultSize, '1216x832');
    assert.equal(mergedImg.nai.apiKey, 'nai-secret-key');
    assert.equal(mergedImg.nai.endpoint, 'https://nai.example.com');
    assert.equal(mergedImg.async.customApi.key, 'sk-img');
});

test('overwrite mode respects preserveLocalSecrets toggle', () => {
    const local = makeSampleSections();
    const incomingEmpty = sanitizePluginBackupSnapshot({
        imageConfig: { nai: { apiKey: '', endpoint: '', endpointPresets: [], defaultSize: '1024x1024' } },
    }).sections.imageConfig;

    const keepRes = mergePluginBackupSection('imageConfig', local.imageConfig, incomingEmpty, { mode: 'overwrite', preserveLocalSecrets: true });
    assert.equal(keepRes.nai.defaultSize, '1024x1024');
    assert.equal(keepRes.nai.apiKey, 'nai-secret-key');

    const replaceRes = mergePluginBackupSection('imageConfig', local.imageConfig, incomingEmpty, { mode: 'overwrite', preserveLocalSecrets: false });
    assert.equal(replaceRes.nai.defaultSize, '1024x1024');
    assert.equal(replaceRes.nai.apiKey, '');
});

test('computePluginBackupDiffSummary reports unchanged, modified, and added accurately', () => {
    const local = makeSampleSections();
    const incoming = {
        moduleConfig: {
            ...local.moduleConfig,
            modules: [...local.moduleConfig.modules, { id: 'm2', name: 'mod_new', displayName: '新模块' }],
        },
        characters: local.characters,
        imageOutfits: { schemaVersion: 2, outfits: [{ id: 'o1', name: 'O1' }], bindings: { cardDefaults: {}, chatOverrides: {} } },
    };

    const { items } = computePluginBackupDiffSummary(local, incoming, ['moduleConfig', 'characters', 'imageOutfits'], { mode: 'merge', preserveLocalSecrets: true });
    const modItem = items.find(i => i.id === 'moduleConfig');
    const charItem = items.find(i => i.id === 'characters');
    const outfitItem = items.find(i => i.id === 'imageOutfits');

    assert.equal(modItem.status, 'modified');
    assert.ok(modItem.diffDetail.includes('+1 新增'));
    assert.equal(charItem.status, 'unchanged');
    assert.equal(outfitItem.status, 'added');
});

console.log(`\nALL ${passed} PHASE 4 TESTS PASSED`);
