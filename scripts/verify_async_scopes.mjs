// scripts/verify_async_scopes.mjs
// 纯逻辑验证：集中式 async_config 按项 4 分组覆写、跟随解析、旧配置一次性迁移及文生图自动规划默认值。
// 运行：node scripts/verify_async_scopes.mjs

import assert from 'node:assert/strict';
import {
    ASYNC_OVERRIDE_GROUPS,
    normalizeAsyncConfig,
    normalizeScopeAsyncEntry,
    isScopeGroupOverridden,
    getScopeOverriddenGroups,
    setScopeGroupOverride,
    resolveScopeAsyncConfigCore,
    migrateLegacyScopeAsyncCore,
} from '../src/config/asyncConfigTemplate.js';
import { normalizeImageConfig, createDefaultImageConfig } from '../src/config/imageConfigTemplate.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('ASYNC_OVERRIDE_GROUPS covers the 5 expected semantic override groups', () => {
    assert.deepEqual(ASYNC_OVERRIDE_GROUPS, ['generationMode', 'preset', 'api', 'model', 'showDebug']);
});

test('setScopeGroupOverride initializes from globalCfg when enabled and removes keys when disabled', () => {
    const globalCfg = normalizeAsyncConfig({
        generationMode: 'pipeline',
        presetName: 'GlobalPreset',
        useIndependentApi: true,
        customApi: {
            apiurl: 'https://example.com/v1',
            secretId: 'sec_1',
            model: 'gpt-global',
            source: 'openai',
            temperature: 0.5,
            max_tokens: 4096,
        },
        showDebug: false,
    });

    const entry = normalizeScopeAsyncEntry({});
    assert.deepEqual(getScopeOverriddenGroups(entry), []);

    for (const g of ASYNC_OVERRIDE_GROUPS) {
        setScopeGroupOverride(entry, g, true, globalCfg);
        assert.equal(isScopeGroupOverridden(entry, g), true);
    }
    assert.deepEqual(getScopeOverriddenGroups(entry), ASYNC_OVERRIDE_GROUPS);
    assert.equal(entry.overrides.presetName, 'GlobalPreset');
    assert.equal(entry.overrides.useIndependentApi, true);
    assert.equal(entry.overrides.customApi.model, 'gpt-global');
    assert.equal(entry.overrides.showDebug, false);

    // Mutating entry customApi does not mutate globalCfg customApi
    entry.overrides.customApi.model = 'gpt-local';
    assert.equal(globalCfg.customApi.model, 'gpt-global');

    // Disable 4 groups, keep only api overridden
    setScopeGroupOverride(entry, 'generationMode', false, globalCfg);
    setScopeGroupOverride(entry, 'preset', false, globalCfg);
    setScopeGroupOverride(entry, 'model', false, globalCfg);
    setScopeGroupOverride(entry, 'showDebug', false, globalCfg);
    assert.deepEqual(getScopeOverriddenGroups(entry), ['api']);
    assert.equal(entry.overrides.generationMode, undefined);
    assert.equal(entry.overrides.presetName, undefined);
    assert.equal(entry.overrides.model, undefined);
    assert.equal(entry.overrides.showDebug, undefined);
});

test('model override works independently from api channel override', () => {
    const globalCfg = normalizeAsyncConfig({
        useIndependentApi: true,
        customApi: {
            apiurl: 'https://global-proxy/v1',
            key: 'sk-global',
            model: 'model-global',
            source: 'openai',
        },
        scopes: {
            modules: {
                overrides: {
                    model: 'model-only-override',
                },
            },
            images: {
                overrides: {
                    useIndependentApi: true,
                    customApi: {
                        apiurl: 'https://img-proxy/v1',
                        key: 'sk-img',
                        model: 'model-from-api-ov',
                        source: 'openai',
                    },
                    model: 'model-wins-over-api',
                },
            },
        },
        scopesMigrated: true,
    });

    // Only model overridden: keeps global apiurl/key, overrides model
    const modRes = resolveScopeAsyncConfigCore(globalCfg, 'modules');
    assert.equal(modRes.useIndependentApi, true);
    assert.equal(modRes.customApi.apiurl, 'https://global-proxy/v1');
    assert.equal(modRes.customApi.key, 'sk-global');
    assert.equal(modRes.customApi.model, 'model-only-override');

    // Both api and model overridden: api provides url/key, model override wins for model
    const imgRes = resolveScopeAsyncConfigCore(globalCfg, 'images');
    assert.equal(imgRes.customApi.apiurl, 'https://img-proxy/v1');
    assert.equal(imgRes.customApi.key, 'sk-img');
    assert.equal(imgRes.customApi.model, 'model-wins-over-api');

    // Turning off model override restores api/global model
    const entry = normalizeScopeAsyncEntry(globalCfg.scopes.images);
    setScopeGroupOverride(entry, 'model', false, globalCfg);
    const globalAfter = normalizeAsyncConfig({
        ...globalCfg,
        scopes: { ...globalCfg.scopes, images: entry },
    });
    const imgResAfter = resolveScopeAsyncConfigCore(globalAfter, 'images');
    assert.equal(imgResAfter.customApi.model, 'model-from-api-ov');

    // api override with empty customApi.model falls back to global model
    const fallbackCfg = normalizeAsyncConfig({
        useIndependentApi: true,
        customApi: { apiurl: 'https://global/v1', key: 'sk-g', model: 'global-fallback-model', source: 'openai' },
        scopes: {
            diary: {
                overrides: {
                    useIndependentApi: true,
                    customApi: { apiurl: 'https://diary/v1', key: 'sk-d', model: '', source: 'openai' },
                },
            },
        },
        scopesMigrated: true,
    });
    const diaryRes = resolveScopeAsyncConfigCore(fallbackCfg, 'diary');
    assert.equal(diaryRes.customApi.apiurl, 'https://diary/v1');
    assert.equal(diaryRes.customApi.model, 'global-fallback-model');
});

test('resolveScopeAsyncConfigCore merges only overridden groups and keeps un-overridden fields synced with global', () => {
    const globalV1 = normalizeAsyncConfig({
        generationMode: 'pipeline',
        presetName: 'StoryPreset',
        useIndependentApi: false,
        showDebug: true,
        scopes: {
            images: {
                overrides: {
                    useIndependentApi: true,
                    customApi: {
                        apiurl: 'https://cheap-api/v1',
                        key: 'sk-img',
                        model: 'gpt-4o-mini',
                        source: 'openai',
                    },
                },
            },
        },
        scopesMigrated: true,
    });

    const res1 = resolveScopeAsyncConfigCore(globalV1, 'images', {
        imageConfig: { enabled: true, prompt: { autoGenerateOnMessageEnd: true, autoGenerateTrigger: 'tailCheck' } },
    });
    assert.equal(res1.useIndependentApi, true);
    assert.equal(res1.customApi.model, 'gpt-4o-mini');
    assert.equal(res1.presetName, 'StoryPreset');
    assert.equal(res1.showDebug, true);
    assert.equal(res1.enabled, true);
    assert.equal(res1.autoGenerateOnMessageEnd, true);
    assert.equal(res1.autoGenerateTrigger, 'tailCheck');

    // Changing global presetName/showDebug immediately reflects in 'images' while keeping its 'api' override
    const globalV2 = normalizeAsyncConfig({
        ...globalV1,
        presetName: 'UpdatedPreset',
        showDebug: false,
    });
    const res2 = resolveScopeAsyncConfigCore(globalV2, 'images', {
        imageConfig: createDefaultImageConfig(),
    });
    assert.equal(res2.presetName, 'UpdatedPreset');
    assert.equal(res2.showDebug, false);
    assert.equal(res2.useIndependentApi, true);
    assert.equal(res2.customApi.model, 'gpt-4o-mini');
    assert.equal(res2.enabled, false);
    assert.equal(res2.autoGenerateOnMessageEnd, false);
    assert.equal(res2.autoGenerateTrigger, 'always');
});

test('resolveScopeAsyncConfigCore enforces domain auto-generate defaults for modules and images', () => {
    const globalCfg = normalizeAsyncConfig({ scopesMigrated: true });
    const modResolved = resolveScopeAsyncConfigCore(globalCfg, 'modules', {
        moduleAsync: { enabled: true },
    });
    assert.equal(modResolved.enabled, true);
    assert.equal(modResolved.autoGenerateOnMessageEnd, true);
    assert.equal(modResolved.autoGenerateTrigger, 'always');

    const imgResolved = resolveScopeAsyncConfigCore(globalCfg, 'images', {
        imageConfig: { enabled: true, prompt: {} },
    });
    assert.equal(imgResolved.enabled, true);
    assert.equal(imgResolved.autoGenerateOnMessageEnd, false);
    assert.equal(imgResolved.autoGenerateTrigger, 'always');
});

test('migrateLegacyScopeAsyncCore migrates followGlobal=false blocks idempotently', () => {
    const baseGlobal = normalizeAsyncConfig({
        generationMode: 'pipeline',
        presetName: 'DefaultPreset',
        useIndependentApi: false,
        showDebug: true,
        scopesMigrated: false,
    });

    const first = migrateLegacyScopeAsyncCore(baseGlobal, {
        moduleAsync: {
            followGlobal: false,
            generationMode: 'pipeline',
            presetName: 'ModulePreset',
            useIndependentApi: false,
            showDebug: true,
        },
        imageConfig: {
            async: {
                followGlobal: false,
                useIndependentApi: true,
                customApi: { apiurl: 'https://img/v1', key: 'k1', model: 'm1', source: 'openai' },
                showDebug: false,
                presetName: 'DefaultPreset',
            },
        },
        generators: [
            { name: 'diary', async: { followGlobal: true, presetName: 'IgnoredBecauseFollowGlobalTrue' } },
            { name: 'summary', async: { followGlobal: false, generationMode: 'raw', showDebug: true, presetName: 'DefaultPreset' } },
        ],
    });

    assert.equal(first.migrated, true);
    assert.equal(first.config.scopesMigrated, true);
    assert.equal(first.config.scopes.modules?.overrides?.presetName, 'ModulePreset');
    assert.equal(first.config.scopes.modules?.overrides?.showDebug, undefined);
    assert.equal(first.config.scopes.images?.overrides?.useIndependentApi, true);
    assert.equal(first.config.scopes.images?.overrides?.customApi?.model, 'm1');
    assert.equal(first.config.scopes.images?.overrides?.showDebug, false);
    assert.equal(first.config.scopes.diary, undefined);
    assert.equal(first.config.scopes.summary?.overrides?.generationMode, 'raw');

    // Second invocation is idempotent
    const second = migrateLegacyScopeAsyncCore(first.config, {
        moduleAsync: { followGlobal: false, presetName: 'ChangedShouldNotApply' },
    });
    assert.equal(second.migrated, false);
    assert.equal(second.config.scopes.modules?.overrides?.presetName, 'ModulePreset');
});

test('normalizeImageConfig preserves prompt.autoGenerateOnMessageEnd and autoGenerateTrigger', () => {
    const def = createDefaultImageConfig();
    assert.equal(def.prompt.autoGenerateOnMessageEnd, false);
    assert.equal(def.prompt.autoGenerateTrigger, 'always');

    const norm = normalizeImageConfig({
        enabled: true,
        prompt: {
            autoGenerateOnMessageEnd: true,
            autoGenerateTrigger: 'tailCheck',
        },
    });
    assert.equal(norm.prompt.autoGenerateOnMessageEnd, true);
    assert.equal(norm.prompt.autoGenerateTrigger, 'tailCheck');
});

console.log(`\nAll ${passed} async-scope checks passed.`);
