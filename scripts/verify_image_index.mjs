// scripts/verify_image_index.mjs
// 纯逻辑验证：持久化媒体索引核心、孤立磁盘图识别、配图方案合并与 generator meta.model 持久化。
// 运行：node scripts/verify_image_index.mjs

import assert from 'node:assert/strict';
import {
    createEmptyImageIndex,
    normalizeImageIndex,
    upsertImageIndexRecord,
    removeImageIndexByPaths,
    replaceChatImagesInIndex,
    listIndexedCharactersAndChats,
    getIndexedImagesForChat,
    computeOrphanDiskImages,
    findPathByContentHash,
    setContentHashMapping,
} from '../src/services/image/imageIndexCore.js';
import {
    parseImagePlanText,
    serializeImagePlanToTags,
    preserveImagesOnEditedSlots,
    mergeImagePlansCore,
    upgradeChatImagePlansTagCore,
} from '../src/services/image/imagePlanParser.js';
import {
    md5Utf8,
    planChatChatu8Migration,
    buildMigratedImagePlan,
} from '../src/services/image/chatu8ChatMigratorCore.js';
import {
    extractVersionMeta,
    writeVersionMetaOnNode,
} from '../src/core/floorVersionModel.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('upsertImageIndexRecord and removeImageIndexByPaths normalize paths accurately', () => {
    const idx = createEmptyImageIndex();
    assert.equal(upsertImageIndexRecord(idx, {
        path: '/user/images/ccore_images/a.png',
        charName: 'Alice',
        chatName: 'chat1',
        mesId: 3,
        slotId: 's1',
        promptSummary: 'sunlight forest',
        createdAt: 1000,
        isActive: true,
    }), true);
    assert.ok(idx.items['user/images/ccore_images/a.png']);

    const norm = normalizeImageIndex(idx);
    assert.equal(norm.items['user/images/ccore_images/a.png'].charName, 'Alice');

    assert.equal(removeImageIndexByPaths(norm, ['/user/images/ccore_images/a.png']), 1);
    assert.equal(Object.keys(norm.items).length, 0);
});

test('replaceChatImagesInIndex isolates chats and removes stale paths in target chat only', () => {
    const idx = createEmptyImageIndex();
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/alice_old.png', charName: 'Alice', chatName: 'c1', mesId: 1, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/alice_keep.png', charName: 'Alice', chatName: 'c1', mesId: 2, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/bob_keep.png', charName: 'Bob', chatName: 'c2', mesId: 1, slotId: 's1' });

    const res = replaceChatImagesInIndex(idx, {
        charName: 'Alice',
        chatName: 'c1',
        items: [
            { path: 'user/images/ccore_images/alice_keep.png', mesId: 2, slotId: 's1', createdAt: 200 },
            { path: 'user/images/ccore_images/alice_new.png', mesId: 4, slotId: 's2', createdAt: 300 },
        ],
    });
    assert.deepEqual(res, { added: 1, updated: 1, removed: 1 });
    assert.equal(idx.items['user/images/ccore_images/alice_old.png'], undefined);
    assert.ok(idx.items['user/images/ccore_images/alice_keep.png']);
    assert.ok(idx.items['user/images/ccore_images/alice_new.png']);
    assert.ok(idx.items['user/images/ccore_images/bob_keep.png']);

    const catalog = listIndexedCharactersAndChats(idx);
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].charName, 'Alice');
    assert.equal(catalog[0].chats[0].count, 2);

    const aliceImgs = getIndexedImagesForChat(idx, 'Alice', 'c1');
    assert.deepEqual(aliceImgs.map(x => x.mesId), [2, 4]);

    // 幂等性：内容完全一致再次同步应返回全 0（避免触发无意义重渲递归）
    const resNoop = replaceChatImagesInIndex(idx, {
        charName: 'Alice',
        chatName: 'c1',
        items: [
            { path: 'user/images/ccore_images/alice_keep.png', mesId: 2, slotId: 's1', createdAt: 200 },
            { path: 'user/images/ccore_images/alice_new.png', mesId: 4, slotId: 's2', createdAt: 300 },
        ],
    });
    assert.deepEqual(resNoop, { added: 0, updated: 0, removed: 0 });

    // 字段真实变化时应计入 updated
    const resChanged = replaceChatImagesInIndex(idx, {
        charName: 'Alice',
        chatName: 'c1',
        items: [
            { path: 'user/images/ccore_images/alice_keep.png', mesId: 2, slotId: 's1', createdAt: 200, isActive: true },
            { path: 'user/images/ccore_images/alice_new.png', mesId: 4, slotId: 's2', createdAt: 300 },
        ],
    });
    assert.deepEqual(resChanged, { added: 0, updated: 1, removed: 0 });
});

test('computeOrphanDiskImages protects indexed images, avatars, and preset previews', () => {
    const idx = createEmptyImageIndex();
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/chat_img.png', charName: 'A', chatName: 'c1', mesId: 0, slotId: 's1' });

    const charStore = {
        characters: [{ id: 'ch1', name: 'Alice', avatarPath: 'user/images/ccore_images/char_avatar_1.png', avatarPaths: ['user/images/ccore_images/char_avatar_2.png'] }],
    };
    const promptLib = {
        groups: [{
            id: 'g1',
            type: 'image',
            name: 'Style',
            prompts: [{ id: 'p1', label: 'StyleA', previewImageRef: { provider: 'ccore', path: 'user/images/ccore_images/preset_preview_1.png' } }],
        }],
    };

    const disk = [
        'user/images/ccore_images/chat_img.png',
        'user/images/ccore_images/char_avatar_1.png',
        'user/images/ccore_images/char_avatar_2.png',
        'user/images/ccore_images/preset_preview_1.png',
        'user/images/ccore_images/orphan_1.png',
        '/user/images/ccore_images/orphan_2.png',
    ];

    const orphans = computeOrphanDiskImages(disk, { index: idx, characterStore: charStore, promptLibrary: promptLib });
    assert.deepEqual(orphans, [
        'user/images/ccore_images/orphan_1.png',
        'user/images/ccore_images/orphan_2.png',
    ]);
});

test('mergeImagePlansCore renumbers colliding slotIds and preserves images & serialized text', () => {
    const targetPlan = {
        source: 'ai',
        slots: [
            { slotId: 's1', anchor: { para: 0, at: 'after', quote: 'A' }, prompt: { scene: 'forest' }, images: [{ imageId: 'i1', path: 'p1.png' }], activeImageId: 'i1' },
            { slotId: 's3', anchor: { para: 1, at: 'after', quote: 'B' }, prompt: { scene: 'lake' }, images: [], activeImageId: '' },
        ],
    };
    const sourcePlan = {
        source: 'manual',
        slots: [
            { slotId: 's1', anchor: { para: 2, at: 'after', quote: 'C' }, prompt: { scene: 'castle' }, images: [{ imageId: 'i2', path: 'p2.png' }], activeImageId: 'i2' },
            { slotId: 's2', anchor: { para: 3, at: 'after', quote: 'D' }, prompt: { scene: 'night sky' }, images: [], activeImageId: '' },
        ],
    };

    const { plan, addedCount } = mergeImagePlansCore(targetPlan, sourcePlan);
    assert.equal(addedCount, 2);
    assert.deepEqual(plan.slots.map(s => s.slotId), ['s1', 's3', 's4', 's5']);
    assert.equal(plan.slots[2].images[0].path, 'p2.png');
    assert.equal(plan.slots[2].activeImageId, 'i2');
    assert.ok(plan.text.includes('castle'));
    assert.ok(plan.text.includes('night sky'));
    // Original objects not mutated
    assert.equal(targetPlan.slots.length, 2);
    assert.equal(sourcePlan.slots[0].slotId, 's1');
});

test('floorVersionModel preserves meta.model across writeVersionMetaOnNode and extractVersionMeta', () => {
    const node = {
        swipe_id: 0,
        swipes: {
            0: { text: 'hello world', promptIds: ['p1'] },
        },
    };
    assert.equal(writeVersionMetaOnNode(node, 0, { promptIds: ['p1'], model: 'claude-sonnet-4' }), true);
    const meta = extractVersionMeta(node, 0);
    assert.equal(meta.model, 'claude-sonnet-4');
    assert.deepEqual(meta.promptIds, ['p1']);
});

test('contentHashes supports lookup, normalization, and cleanup on path removal', () => {
    const idx = createEmptyImageIndex();
    assert.equal(setContentHashMapping(idx, 'AABBCC', '/user/images/ccore_images/hash_img.png'), true);
    const norm = normalizeImageIndex(idx);
    assert.equal(findPathByContentHash(norm, 'aabbcc'), 'user/images/ccore_images/hash_img.png');
    removeImageIndexByPaths(norm, ['user/images/ccore_images/hash_img.png']);
    assert.equal(findPathByContentHash(norm, 'aabbcc'), '');
});

test('slotId persists in [scene|id:...] and preserveImagesOnEditedSlots survives insert/delete/reorder', () => {
    const prevPlan = {
        slots: [
            {
                slotId: 's1',
                anchor: { para: 0, quote: 'first para', at: 'after', occurrence: 0 },
                prompt: { scene: 'forest', size: '832x1216', characters: [] },
                images: [{ imageId: 'i1', path: 'p1.png' }],
                activeImageId: 'i1',
                migratedFrom: { source: 'chatu8', md5: 'm1', rawPrompt: 'orig forest', originalTag: 'orig forest' },
            },
            {
                slotId: 's2',
                anchor: { para: 1, quote: 'second para', at: 'after', occurrence: 0 },
                prompt: { scene: 'lake', size: '832x1216', characters: [] },
                images: [{ imageId: 'i2', path: 'p2.png' }],
                activeImageId: 'i2',
            },
        ],
    };

    const serialized = serializeImagePlanToTags(prevPlan);
    assert.ok(serialized.includes('[scene|id:s1|'));
    assert.ok(serialized.includes('[scene|id:s2|'));

    // 模拟在顶部插入新槽位，并删掉 s1、保留 s2（且改写 s2 的 scene）
    const editedRaw = [
        '<image>',
        '[scene|pos:intro|at:after|tags:new opening scene]',
        '</image>',
        '<image>',
        '[scene|id:s2|pos:second para|at:after|tags:lake at sunset]',
        '</image>',
    ].join('\n');

    const parsed = parseImagePlanText(editedRaw, { messageText: 'intro\n\nfirst para\n\nsecond para' });
    const merged = preserveImagesOnEditedSlots(parsed.slots, prevPlan.slots, {
        explicitSlotIds: parsed.explicitSlotIds,
    });
    assert.equal(merged.length, 2);
    assert.equal(merged[0].slotId, 's1');
    assert.equal(merged[0].images.length, 0);
    assert.equal(merged[1].slotId, 's2');
    assert.equal(merged[1].images[0].path, 'p2.png');
    assert.equal(merged[1].activeImageId, 'i2');

    // 验证删除中间槽位并无 id 回退到 quote 匹配
    const noIdEdited = '<image>\n[scene|pos:first para|at:after|tags:forest night]\n</image>';
    const parsedNoId = parseImagePlanText(noIdEdited, { messageText: 'first para\n\nsecond para' });
    const mergedNoId = preserveImagesOnEditedSlots(parsedNoId.slots, prevPlan.slots, {
        explicitSlotIds: parsedNoId.explicitSlotIds,
    });
    assert.equal(mergedNoId[0].images[0].path, 'p1.png');
    assert.equal(mergedNoId[0].migratedFrom?.rawPrompt, 'orig forest');
});

test('planChatChatu8Migration scans all non-active swipes and preserves migratedFrom metadata', () => {
    const tag0 = '1girl, castle, sunset';
    const tag1 = '1boy, forest, rain';
    const md5_0 = md5Utf8(tag0);
    const md5_1 = md5Utf8(tag1);
    const chatMessages = [
        {
            name: 'Hero',
            is_user: false,
            swipe_id: 1,
            mes: `Alt branch text.\n<image>image###${tag1}###</image>`,
            swipes: [
                `First branch text.\n<image>image###${tag0}###</image>`,
                `Alt branch text.\n<image>image###${tag1}###</image>`,
            ],
        },
    ];
    const chatu8Settings = {
        startTag: 'image###',
        endTag: '###',
        jiuguanStorage: {
            [md5_0]: { change: tag0, index: 0, images: [{ path: '/a.png', date: 100 }] },
            [md5_1]: { change: tag1, index: 0, images: [{ path: '/b.png', date: 200 }] },
        },
    };
    const res = planChatChatu8Migration(chatMessages, chatu8Settings);
    assert.equal(res.summary.matchedFloors, 1);
    assert.equal(res.summary.totalBranches, 2);
    assert.equal(res.summary.nonActiveBranches, 1);
    assert.equal(res.floors[0].outerSwipeId, 0);
    assert.equal(res.floors[0].isActiveSwipe, false);
    assert.equal(res.floors[1].outerSwipeId, 1);
    assert.equal(res.floors[1].isActiveSwipe, true);

    const plan = buildMigratedImagePlan(res.floors[0], [[{ imageId: 'img1', path: 'user/images/ccore_images/a.png', createdAt: 100 }]]);
    assert.equal(plan.source, 'migrated');
    assert.equal(plan.slots[0].prompt.scene, tag0);
    assert.equal(plan.slots[0].migratedFrom?.source, 'chatu8');
    assert.equal(plan.slots[0].migratedFrom?.rawPrompt, tag0);
    assert.equal(plan.slots[0].migratedFrom?.md5, md5_0);
});

test('upgradeChatImagePlansTagCore upgrades main & extra plans without touching body or images', () => {
    const messages = [
        {
            mes: '正文保留 <image>literal text</image>',
            ccore: {
                generators: {
                    images: {
                        0: {
                            swipe_id: 0,
                            swipes: {
                                0: {
                                    text: '<image>\n[scene|pos:p1|tags:forest]\n</image>',
                                    slots: [{
                                        slotId: 's1',
                                        anchor: { para: 0, quote: 'p1', at: 'after', occurrence: 0 },
                                        prompt: { scene: 'forest', size: '832x1216', characters: [] },
                                        images: [{ imageId: 'im1', path: 'user/images/ccore_images/im1.png' }],
                                        activeImageId: 'im1',
                                        migratedFrom: { source: 'chatu8', md5: 'm1', rawPrompt: 'forest', originalTag: 'forest' },
                                    }],
                                },
                            },
                        },
                    },
                    extraStory: {
                        0: {
                            swipe_id: 0,
                            swipes: {
                                0: {
                                    text: '番外正文',
                                    images: {
                                        swipe_id: 0,
                                        swipes: {
                                            0: {
                                                text: '<image>\n[scene|pos:e1|tags:beach]\n</image>',
                                                slots: [{
                                                    slotId: 's2',
                                                    anchor: { para: 0, quote: 'e1', at: 'after', occurrence: 0 },
                                                    prompt: { scene: 'beach', size: '1216x832', characters: [] },
                                                    images: [],
                                                    activeImageId: '',
                                                }],
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    ];

    const res = upgradeChatImagePlansTagCore(messages);
    assert.deepEqual(res, { changedPlans: 2, changedFloors: 1 });
    assert.equal(messages[0].mes, '正文保留 <image>literal text</image>');

    const mainPlan = messages[0].ccore.generators.images[0].swipes[0];
    assert.ok(mainPlan.text.includes('<ccore_image>'));
    assert.ok(mainPlan.text.includes('[scene|id:s1|'));
    assert.equal(mainPlan.slots[0].images[0].imageId, 'im1');
    assert.equal(mainPlan.slots[0].migratedFrom?.md5, 'm1');

    const extraPlan = messages[0].ccore.generators.extraStory[0].swipes[0].images.swipes[0];
    assert.ok(extraPlan.text.includes('<ccore_image>'));
    assert.ok(extraPlan.text.includes('[scene|id:s2|'));

    // 幂等性
    assert.deepEqual(upgradeChatImagePlansTagCore(messages), { changedPlans: 0, changedFloors: 0 });
});

console.log(`\nAll ${passed} image-index & merge checks passed.`);
