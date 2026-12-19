// scripts/verify_image_media_migration.mjs
// 纯逻辑验证：本插件媒体资产收集/阅读流/红心收藏切换 + 智绘姬当前聊天文内图片提取与锚点迁移规划。
// 运行：node scripts/verify_image_media_migration.mjs

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    normalizeMediaPath,
    makeCcoreFavKey,
    collectChatCcoreImages,
    collectCharacterAvatarAssets,
    collectPresetPreviewAssets,
    buildCcoreReadFloors,
    toggleFavoriteInStoreData,
} from '../src/services/image/ccoreMediaCore.js';
import {
    md5Utf8,
    extractChatu8TagsFromBody,
    stripChatu8TagsFromBody,
    resolveChatu8StorageKey,
    computeMigratedSlotAnchor,
    planChatChatu8Migration,
    buildMigratedImagePlan,
} from '../src/services/image/chatu8ChatMigratorCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('collectChatCcoreImages reads all outer swipes and plan versions while marking only current active entries', () => {
    const mockChat = [
        { name: 'User', is_user: true, mes: 'Hi' },
        {
            name: 'Alice',
            is_user: false,
            swipe_id: 0,
            ccore: {
                generators: {
                    images: {
                        '0': {
                            swipe_id: 1,
                            swipes: {
                                0: { slots: [{ slotId: 's1', activeImageId: 'old', images: [{ imageId: 'old', path: 'user/images/ccore_images/old.png' }] }] },
                                1: {
                                    slots: [
                                        {
                                            slotId: 's1',
                                            activeImageId: 'img_2',
                                            prompt: { scene: 'sunny garden', size: '832x1216', presetId: 'preset_a', characters: [{ ref: { name: 'Alice' } }] },
                                            images: [
                                                { imageId: 'img_1', path: '/user/images/ccore_images/1.png', createdAt: 100 },
                                                { imageId: 'img_2', path: 'user/images/ccore_images/2.png', createdAt: 200, seed: 42 },
                                            ],
                                        },
                                    ],
                                },
                            },
                        },
                        '1': {
                            swipe_id: 0,
                            swipes: {
                                0: {
                                    slots: [{
                                        slotId: 's1',
                                        activeImageId: 'img_sw1',
                                        prompt: { scene: 'alternate swipe branch' },
                                        images: [{ imageId: 'img_sw1', path: 'user/images/ccore_images/swipe1.png', createdAt: 250 }],
                                    }],
                                },
                            },
                        },
                    },
                },
            },
        },
        {
            name: 'Alice',
            is_user: false,
            swipe_id: 0,
            extra: {
                ccore: {
                    generators: {
                        images: {
                            '0': {
                                swipe_id: 0,
                                swipes: {
                                    0: {
                                        slots: [{
                                            slotId: 's1',
                                            activeImageId: 'img_3',
                                            prompt: { scene: 'moonlit rooftop' },
                                            images: [{ imageId: 'img_3', path: 'user/images/ccore_images/3.png', createdAt: 300 }],
                                        }],
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    ];

    const list = collectChatCcoreImages(mockChat, { chatId: 'chat1', characterName: 'Alice' });
    assert.equal(list.length, 5);
    const byId = new Map(list.map(it => [it.imageId, it]));
    assert.equal(byId.get('old').isActive, false);
    assert.equal(byId.get('img_1').isActive, false);
    assert.equal(byId.get('img_2').isActive, true);
    assert.equal(byId.get('img_2').path, 'user/images/ccore_images/2.png');
    assert.equal(byId.get('img_2').seed, 42);
    assert.equal(byId.get('img_sw1').outerSwipeId, 1);
    assert.equal(byId.get('img_sw1').isActive, false);
    assert.equal(byId.get('img_3').mesId, 2);
    assert.equal(byId.get('img_3').isActive, true);

    const ascFloors = buildCcoreReadFloors(list, { onlyCurrent: true, floorOrder: 'asc' });
    assert.equal(ascFloors.length, 2);
    assert.equal(ascFloors[0].floor, 1);
    assert.equal(ascFloors[0].slots[0].images.length, 1);
    assert.equal(ascFloors[0].slots[0].images[0].imageId, 'img_2');
    assert.equal(ascFloors[1].slots[0].images[0].imageId, 'img_3');

    const descFloors = buildCcoreReadFloors(list, { onlyCurrent: false, floorOrder: 'desc' });
    assert.equal(descFloors[0].floor, 2);
    assert.equal(descFloors[1].slots[0].images.length, 4);
});

test('collectCharacterAvatarAssets & collectPresetPreviewAssets & toggleFavoriteInStoreData', () => {
    const avatars = collectCharacterAvatarAssets({
        characters: [{
            id: 'c1',
            name: 'Heroine',
            group: 'Main',
            avatarPath: '/user/images/ccore_images/char_avatar_2.png',
            avatarPaths: ['user/images/ccore_images/char_avatar_1.png', 'user/images/ccore_images/char_avatar_2.png'],
        }],
    });
    assert.equal(avatars.length, 2);
    assert.equal(avatars[0].isCurrentAvatar, true);
    assert.equal(avatars[1].path, 'user/images/ccore_images/char_avatar_1.png');

    const previews = collectPresetPreviewAssets({
        groups: [{
            id: 'pg_img',
            type: 'image',
            name: 'Style',
            prompts: [{ id: 'p1', label: 'Watercolor', previewImageRef: { provider: 'ccore', path: '/user/images/ccore_images/preset_preview_1.jpg' } }],
        }],
    });
    assert.equal(previews.length, 1);
    assert.equal(previews[0].cat, 'ccore_preset');

    const r1 = toggleFavoriteInStoreData({ tags: [], items: [] }, {
        path: '/user/images/ccore_images/1.png',
        cat: 'ccore_chat',
        label: 'Test',
    });
    assert.equal(r1.favorited, true);
    assert.equal(r1.favData.items.length, 1);
    assert.equal(r1.favData.items[0].key, makeCcoreFavKey(normalizeMediaPath('/user/images/ccore_images/1.png')));

    const r2 = toggleFavoriteInStoreData(r1.favData, { path: 'user/images/ccore_images/1.png' });
    assert.equal(r2.favorited, false);
    assert.equal(r2.favData.items.length, 0);
});

test('md5Utf8 matches standard MD5 vectors', () => {
    const stdMd5 = (s) => createHash('md5').update(s, 'utf8').digest('hex');
    assert.equal(md5Utf8('hello'), stdMd5('hello'));
    assert.equal(md5Utf8('1girl, blue sky'), stdMd5('1girl, blue sky'));
    assert.equal(md5Utf8('中文标签_测试\n换行'), stdMd5('中文标签_测试\n换行'));
});

test('extractChatu8TagsFromBody, stripChatu8TagsFromBody, computeMigratedSlotAnchor and planChatChatu8Migration', () => {
    const prompt1 = '1girl, classroom, sunlight';
    const prompt2 = '1girl, night rooftop, moon';
    const md51 = md5Utf8(prompt1);
    const md52 = md5Utf8(prompt2);

    const rawBody = [
        '第一段描写放学后的教室光线。',
        `<image>image###${prompt1}###</image>`,
        '第二段她们来到天台吹风。',
        `<image>image###${prompt2}###</image>`,
    ].join('\n\n');

    const extracted = extractChatu8TagsFromBody(rawBody);
    assert.equal(extracted.length, 2);
    assert.equal(extracted[0].raw, prompt1);
    assert.equal(extracted[1].raw, prompt2);

    const cleaned = stripChatu8TagsFromBody(rawBody);
    assert.equal(cleaned.includes('<image>'), false);
    assert.equal(cleaned.includes('第一段描写放学后的教室光线。'), true);
    assert.equal(cleaned.includes('第二段她们来到天台吹风。'), true);

    const anchor2 = computeMigratedSlotAnchor(rawBody, extracted[1].start);
    assert.equal(anchor2.para, 1);
    assert.equal(anchor2.at, 'after');

    const storage = {
        [md51]: {
            change: prompt1,
            index: 1,
            images: [
                { uuid: 'u1', path: '/user/images/chatu8/a1.png', date: 100 },
                { uuid: 'u2', path: '/user/images/chatu8/a2.png', date: 200 },
            ],
        },
        [md52]: {
            change: prompt2,
            index: 0,
            images: [
                { uuid: 'u3', path: '/user/images/chatu8/b1.png', date: 300 },
            ],
        },
    };
    assert.equal(resolveChatu8StorageKey(prompt1, storage), md51);

    const migration = planChatChatu8Migration([
        { name: 'User', is_user: true, mes: 'Hi' },
        { name: 'Alice', is_user: false, swipe_id: 0, mes: rawBody },
    ], {
        startTag: 'image###',
        endTag: '###',
        jiuguanStorage: storage,
    });

    assert.equal(migration.summary.matchedFloors, 1);
    assert.equal(migration.summary.totalSlots, 2);
    assert.equal(migration.summary.totalImages, 3);
    assert.equal(migration.floors[0].slots[0].activeIndex, 1);

    const plan = buildMigratedImagePlan(migration.floors[0], [
        [
            { imageId: 'img_m1', path: 'user/images/ccore_images/img_m1.png', createdAt: 100 },
            { imageId: 'img_m2', path: 'user/images/ccore_images/img_m2.png', createdAt: 200 },
        ],
        [
            { imageId: 'img_m3', path: 'user/images/ccore_images/img_m3.png', createdAt: 300 },
        ],
    ]);

    assert.equal(plan.slots.length, 2);
    assert.equal(plan.slots[0].activeImageId, 'img_m2');
    assert.equal(plan.slots[1].anchor.para, 1);
    assert.match(plan.text, /\[scene\|id:s1\|pos:第一段描写放学后的教室光线。/);
    assert.match(plan.text, /\[scene\|id:s2\|pos:第二段她们来到天台吹风。/);
});

test('migration keeps unrendered prompt-only slots and strictly matches <image>startTag...endTag</image> only', () => {
    const promptUnrendered = 'Scene Composition: twilight harbor, 1girl standing near railing';
    const promptBare = 'Scene Composition: rain-soaked alley, warm lantern light';
    const promptPlainTag = 'plain unrelated image tag content';
    const promptEscaped = 'Scene Composition: quiet beach at dawn';
    const rawBody = [
        '第一段正文。',
        `<image>image###${promptUnrendered}###</image>`,
        '第二段正文。',
        `image###${promptBare}###`,
        `<image>${promptPlainTag}</image>`,
        `&lt;image&gt;image###${promptEscaped}###&lt;/image&gt;`,
        '<image>\n[scene|id:s9|pos:保留|tags:structured keep]\n</image>',
        '<ccore_image>\n[scene|id:s10|pos:保留|tags:ccore keep]\n</ccore_image>',
    ].join('\n');

    const extracted = extractChatu8TagsFromBody(rawBody, { startTag: 'image###', endTag: '###' });
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0].raw, promptUnrendered);

    const stripped = stripChatu8TagsFromBody(rawBody, { startTag: 'image###', endTag: '###' });
    assert.equal(stripped.includes(promptUnrendered), false);
    assert.equal(stripped.includes(`image###${promptBare}###`), true);
    assert.equal(stripped.includes(`<image>${promptPlainTag}</image>`), true);
    assert.equal(stripped.includes('&lt;image&gt;'), true);
    assert.equal(stripped.includes('[scene|id:s9|'), true);
    assert.equal(stripped.includes('[scene|id:s10|'), true);

    const migPlan = planChatChatu8Migration(
        [{ name: 'Hero', is_user: false, swipe_id: 0, mes: rawBody }],
        { startTag: 'image###', endTag: '###', jiuguanStorage: {} },
    );
    assert.equal(migPlan.summary.totalSlots, 1);
    assert.equal(migPlan.summary.promptOnlySlots, 1);
    assert.equal(migPlan.summary.totalImages, 0);

    const built = buildMigratedImagePlan(migPlan.floors[0], [[]]);
    assert.equal(built.source, 'migrated');
    assert.equal(built.slots.length, 1);
    assert.equal(built.slots[0].images.length, 0);
    assert.equal(built.slots[0].activeImageId, '');
    assert.equal(built.slots[0].prompt.scene, promptUnrendered);
    assert.equal(built.slots[0].migratedFrom?.rawPrompt, promptUnrendered);
    assert.equal(built.text.startsWith('<ccore_image>'), true);
});

console.log(`All ${passed} media & migration checks passed.`);
