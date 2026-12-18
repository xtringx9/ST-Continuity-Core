// scripts/verify_image_presets.mjs
// 纯逻辑验证：提示词库 type: 'image' 画风预设规范化、标签池隔离、解析、孤立预览图回收与智绘姬预设导入规划。
// 运行：node scripts/verify_image_presets.mjs

import assert from 'node:assert/strict';
import {
    IMAGE_GROUP_TYPE,
    DEFAULT_IMAGE_PRESET_GROUP_NAME,
    normalizePreviewImageRef,
    normalizeImagePresetPrompt,
    normalizeImageGroup,
    collectTagsByGroupCategory,
    flattenLibraryImagePresets,
    resolveLibraryImagePreset,
    findOrphanPresetPreviewPaths,
    extractChatu8Presets,
    planChatu8PresetImport,
} from '../src/services/image/imagePresetCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('normalizePreviewImageRef handles string and object refs', () => {
    assert.deepEqual(normalizePreviewImageRef('/ccore_images/preset_preview_1.jpg'), {
        provider: 'ccore',
        path: 'ccore_images/preset_preview_1.jpg',
    });
    assert.deepEqual(normalizePreviewImageRef({ provider: 'chatu8', path: '/a/b.png', id: 'cfg_1' }), {
        provider: 'chatu8',
        path: 'a/b.png',
        id: 'cfg_1',
    });
    assert.equal(normalizePreviewImageRef({}), null);
    assert.equal(normalizePreviewImageRef(''), null);
});

test('normalizeImagePresetPrompt strips text-only keys and normalizes legacy aliases', () => {
    const p = normalizeImagePresetPrompt({
        id: 'p_1',
        name: '平涂清透',
        fixedPrompt: 'masterpiece, best quality',
        fixedPrompt_end: 'soft lighting',
        negative: 'lowres, bad anatomy',
        tags: ['日系', ' 平涂 ', '日系', ''],
        provider: 'NAI',
        favorite: 1,
        role: 'system',
        floorMode: 'range',
        floorRange: '1-5',
        refsMode: 'all',
        previewImageRef: '/user/images/ccore_images/preset_preview_a.jpg',
    });

    assert.equal(p.id, 'p_1');
    assert.equal(p.label, '平涂清透');
    assert.equal(p.content, 'masterpiece, best quality');
    assert.equal(p.fixedPromptEnd, 'soft lighting');
    assert.equal(p.negativePrompt, 'lowres, bad anatomy');
    assert.deepEqual(p.tags, ['日系', '平涂']);
    assert.equal(p.provider, 'nai');
    assert.equal(p.favorite, true);
    assert.deepEqual(p.previewImageRef, {
        provider: 'ccore',
        path: 'user/images/ccore_images/preset_preview_a.jpg',
    });
    assert.equal('role' in p, false);
    assert.equal('floorMode' in p, false);
    assert.equal('floorRange' in p, false);
    assert.equal('refsMode' in p, false);
    assert.equal('fixedPrompt' in p, false);
});

test('normalizeImageGroup merges prompt tags into tagCatalog and strips text-group metadata', () => {
    const grp = normalizeImageGroup({
        id: 'pg_img_1',
        name: '',
        type: 'simple',
        provider: 'sd',
        defaultPromptId: 'p_x',
        quickReplyMode: 'single',
        tagCatalog: ['独立标签'],
        prompts: [
            { id: 'p_1', label: 'A', tags: ['油画', '独立标签'] },
            { id: 'p_2', label: 'B', tags: ['水彩'] },
        ],
    });

    assert.equal(grp.type, IMAGE_GROUP_TYPE);
    assert.equal(grp.name, DEFAULT_IMAGE_PRESET_GROUP_NAME);
    assert.equal(grp.provider, 'sd');
    assert.deepEqual(grp.tagCatalog, ['独立标签', '油画', '水彩']);
    assert.equal('defaultPromptId' in grp, false);
    assert.equal('quickReplyMode' in grp, false);
    assert.equal(grp.prompts[0].provider, 'sd');
});

test('collectTagsByGroupCategory enforces strict isolation between text and image groups', () => {
    const groups = [
        {
            id: 'g_text_1',
            type: 'simple',
            tagCatalog: ['should_be_ignored_on_text'],
            prompts: [
                { id: 't1', label: '总结', tags: ['剧情总结', '通用'] },
            ],
        },
        {
            id: 'g_text_2',
            type: 'generator',
            prompts: [
                { id: 't2', label: '扩写', tags: ['文风'] },
            ],
        },
        {
            id: 'g_img_1',
            type: 'image',
            tagCatalog: ['厚涂', '日系'],
            prompts: [
                { id: 'i1', label: 'P1', tags: ['赛璐璐', '日系'] },
            ],
        },
    ];

    assert.deepEqual(collectTagsByGroupCategory(groups, 'text'), ['剧情总结', '文风', '通用'].sort((a, b) => a.localeCompare(b, 'zh')));
    assert.deepEqual(collectTagsByGroupCategory(groups, 'image'), ['厚涂', '日系', '赛璐璐'].sort((a, b) => a.localeCompare(b, 'zh')));
});

test('flattenLibraryImagePresets & resolveLibraryImagePreset match id, label, externalName and default', () => {
    const library = {
        groups: [
            {
                id: 'g_text',
                type: 'simple',
                prompts: [{ id: 'txt_1', label: '不应匹配', content: 'text prompt' }],
            },
            {
                id: 'g_img',
                type: 'image',
                name: '默认画风',
                provider: 'nai',
                prompts: [
                    {
                        id: 'img_1',
                        label: '清透日系',
                        externalName: 'CleanAnime',
                        content: 'masterpiece, clean lineart',
                        fixedPromptEnd: 'detailed eyes',
                        negativePrompt: 'lowres',
                        tags: ['日系'],
                        favorite: true,
                    },
                    {
                        id: 'img_2',
                        label: '厚涂夜景',
                        content: 'impasto, night sky',
                        fixedPromptEnd: '',
                        negativePrompt: 'blurry',
                    },
                ],
            },
        ],
    };

    const list = flattenLibraryImagePresets(library);
    assert.equal(list.length, 2);
    assert.equal(list[0].id, 'img_1');
    assert.equal(list[0].prefix, 'masterpiece, clean lineart');
    assert.equal(list[0].suffix, 'detailed eyes');
    assert.equal(list[0].negative, 'lowres');

    // Empty ref uses defaultPresetId
    const byDefault = resolveLibraryImagePreset('', { library, defaultPresetId: 'img_2' });
    assert.equal(byDefault.status, 'ok');
    assert.equal(byDefault.id, 'img_2');
    assert.equal(byDefault.prefix, 'impasto, night sky');

    // Both empty => none
    const none = resolveLibraryImagePreset('', { library, defaultPresetId: '' });
    assert.equal(none.status, 'none');
    assert.equal(none.missing, false);

    // Match by case-insensitive label or externalName
    const byLabel = resolveLibraryImagePreset('清透日系', { library });
    assert.equal(byLabel.status, 'ok');
    assert.equal(byLabel.id, 'img_1');

    const byExt = resolveLibraryImagePreset('cleananime', { library });
    assert.equal(byExt.status, 'ok');
    assert.equal(byExt.id, 'img_1');

    // Text-group ID must NOT resolve as image preset
    const notText = resolveLibraryImagePreset('txt_1', { library });
    assert.equal(notText.status, 'missing');
    assert.equal(notText.missing, true);
});

test('findOrphanPresetPreviewPaths only targets unreferenced ccore_images/preset_preview_*', () => {
    const library = {
        groups: [
            {
                id: 'g_img',
                type: 'image',
                prompts: [
                    {
                        id: 'i1',
                        label: 'Keep',
                        previewImageRef: { provider: 'ccore', path: 'user/images/ccore_images/preset_preview_keep.jpg' },
                    },
                ],
            },
        ],
    };

    const orphans = findOrphanPresetPreviewPaths([
        '/user/images/ccore_images/preset_preview_keep.jpg',
        'user/images/ccore_images/preset_preview_old.jpg',
        'user/images/ccore_images/preset_preview_old.jpg',
        'user/images/ccore_images/char_avatar_123.png',
        'user/images/ccore_images/other.png',
    ], library);

    assert.deepEqual(orphans, ['user/images/ccore_images/preset_preview_old.jpg']);
});

test('extractChatu8Presets and planChatu8PresetImport handle skip, overwrite and duplicate', () => {
    const extracted = extractChatu8Presets({
        yushe: {
            Alpha: {
                fixedPrompt: 'p_alpha',
                fixedPrompt_end: 'e_alpha',
                negativePrompt: 'n_alpha',
                previewImageId: 'cfg_1',
            },
            Beta: {
                fixedPrompt: 'p_beta',
                negativePrompt: 'n_beta',
            },
        },
        configImageStorage: {
            cfg_1: { path: 'user/images/chatu8_config/a.png' },
        },
    }, {
        presets: [
            { name: 'Alpha', tags: ['tag1'], favorite: true, createdAt: 1000, updatedAt: 2000, sortOrder: 1 },
        ],
        tags: [{ name: '独立Tag' }],
    });

    assert.equal(extracted.presets.length, 2);
    assert.deepEqual(extracted.tagCatalog, ['tag1', '独立Tag'].sort((a, b) => a.localeCompare(b, 'zh')));
    const alpha = extracted.presets.find(p => p.name === 'Alpha');
    assert.equal(alpha.favorite, true);
    assert.equal(alpha.chatu8PreviewPath, 'user/images/chatu8_config/a.png');

    const existing = [
        normalizeImagePresetPrompt({
            id: 'existing_1',
            label: 'Alpha',
            content: 'old_alpha',
            tags: ['oldTag'],
            previewImageRef: { provider: 'ccore', path: 'user/images/ccore_images/preset_preview_existing.jpg' },
        }),
    ];

    // 1) skip mode drops newly uploaded preview
    const skipPlan = planChatu8PresetImport(existing, [
        { ...alpha, previewImageRef: { provider: 'ccore', path: 'user/images/ccore_images/preset_preview_new.jpg' } },
        extracted.presets.find(p => p.name === 'Beta'),
    ], { conflictMode: 'skip', createIdFn: () => 'new_id_1' });

    assert.equal(skipPlan.skippedCount, 1);
    assert.equal(skipPlan.addedCount, 1);
    assert.equal(skipPlan.prompts.find(p => p.id === 'existing_1').content, 'old_alpha');
    assert.deepEqual(skipPlan.droppedPreviewPaths, ['user/images/ccore_images/preset_preview_new.jpg']);

    // 2) overwrite mode preserves id, merges tags, drops old preview
    const overwritePlan = planChatu8PresetImport(existing, [
        { ...alpha, previewImageRef: { provider: 'ccore', path: 'user/images/ccore_images/preset_preview_new2.jpg' } },
    ], { conflictMode: 'overwrite' });

    assert.equal(overwritePlan.overwrittenCount, 1);
    assert.equal(overwritePlan.prompts[0].id, 'existing_1');
    assert.equal(overwritePlan.prompts[0].content, 'p_alpha');
    assert.deepEqual(overwritePlan.prompts[0].tags, ['oldTag', 'tag1']);
    assert.deepEqual(overwritePlan.droppedPreviewPaths, ['user/images/ccore_images/preset_preview_existing.jpg']);

    // 3) duplicate mode adds "(2)" copy without externalName conflict
    let seq = 0;
    const dupPlan = planChatu8PresetImport(existing, [alpha], {
        conflictMode: 'duplicate',
        createIdFn: () => `dup_${++seq}`,
    });
    assert.equal(dupPlan.duplicatedCount, 1);
    assert.equal(dupPlan.prompts.length, 2);
    assert.equal(dupPlan.prompts[1].label, 'Alpha (2)');
    assert.equal(dupPlan.prompts[1].externalName, '');
});

console.log(`All ${passed} preset verification checks passed.`);
