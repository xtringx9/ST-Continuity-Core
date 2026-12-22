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
    batchSetImageIndexPreset,
    pruneMissingChatsInIndex,
    listIndexedCharactersAndChats,
    getIndexedImagesForChat,
    getImageIndexRefs,
    countOtherImageRefs,
    countOtherChatSlotRefs,
    removeImageIndexRefs,
    expandAllIndexedImageRefs,
    computeOrphanDiskImages,
    findPathByContentHash,
    setContentHashMapping,
    upsertArchivedImageRecord,
    removeArchivedImageRecords,
    listArchivedImages,
    IMAGE_INDEX_VERSION,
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

test('imageIndex v2 merges multi-chat refs, upgrades v1 losslessly, and protects shared contentHashes', () => {
    // v1 -> v2 无损升级
    const legacyV1 = {
        version: 1,
        updatedAt: 100,
        items: {
            'user/images/ccore_images/shared.png': {
                path: 'user/images/ccore_images/shared.png',
                charName: 'Alice',
                chatName: 'chat_a',
                mesId: 2,
                outerSwipeId: 0,
                planSwipeId: 0,
                slotId: 's1',
                imageId: 'img_a',
                createdAt: 1000,
                isActive: true,
            },
        },
        contentHashes: {
            abc123: 'user/images/ccore_images/shared.png',
        },
    };
    const upgraded = normalizeImageIndex(legacyV1);
    assert.equal(upgraded.version, IMAGE_INDEX_VERSION);
    assert.equal(upgraded.items['user/images/ccore_images/shared.png'].refs.length, 1);
    assert.equal(upgraded.items['user/images/ccore_images/shared.png'].charName, 'Alice');

    // upsert 合并聊天 B 对同一路径的引用（不覆盖聊天 A）
    upsertImageIndexRecord(upgraded, {
        path: 'user/images/ccore_images/shared.png',
        charName: 'Bob',
        chatName: 'chat_b',
        mesId: 5,
        outerSwipeId: 0,
        planSwipeId: 0,
        slotId: 's3',
        imageId: 'img_b',
        createdAt: 2000,
        isActive: true,
    });
    assert.equal(getImageIndexRefs(upgraded, 'user/images/ccore_images/shared.png').length, 2);
    assert.equal(getIndexedImagesForChat(upgraded, 'Alice', 'chat_a').length, 1);
    assert.equal(getIndexedImagesForChat(upgraded, 'Bob', 'chat_b').length, 1);
    assert.equal(getIndexedImagesForChat(upgraded, 'Bob', 'chat_b')[0].sharedChatCount, 2);

    const catalog = listIndexedCharactersAndChats(upgraded);
    assert.equal(catalog.length, 2);
    assert.equal(catalog.find(x => x.charName === 'Alice').chats[0].count, 1);
    assert.equal(catalog.find(x => x.charName === 'Bob').chats[0].count, 1);
    assert.equal(expandAllIndexedImageRefs(upgraded).length, 2);

    // 同步聊天 B 移除了 shared.png，聊天 A 引用与条目必须完好保留
    const syncB = replaceChatImagesInIndex(upgraded, { charName: 'Bob', chatName: 'chat_b', items: [] });
    assert.deepEqual(syncB, { added: 0, updated: 1, removed: 0 });
    assert.equal(getImageIndexRefs(upgraded, 'user/images/ccore_images/shared.png').length, 1);
    assert.equal(getIndexedImagesForChat(upgraded, 'Alice', 'chat_a').length, 1);
    assert.equal(findPathByContentHash(upgraded, 'abc123'), 'user/images/ccore_images/shared.png');

    // 重新加回聊天 B 并通过 removeImageIndexRefs 删除聊天 A 的引用
    upsertImageIndexRecord(upgraded, {
        path: 'user/images/ccore_images/shared.png',
        charName: 'Bob',
        chatName: 'chat_b',
        mesId: 5,
        slotId: 's3',
        imageId: 'img_b',
    });
    assert.equal(countOtherImageRefs(upgraded, 'user/images/ccore_images/shared.png', { charName: 'Alice', chatName: 'chat_a', slotId: 's1', imageId: 'img_a' }), 1);
    const rmA = removeImageIndexRefs(upgraded, 'user/images/ccore_images/shared.png', { charName: 'Alice', chatName: 'chat_a', slotId: 's1', imageId: 'img_a' });
    assert.deepEqual(rmA, { removed: 1, removedEntry: false, remainingRefs: 1 });
    assert.equal(findPathByContentHash(upgraded, 'abc123'), 'user/images/ccore_images/shared.png');

    // 删除最后一条引用（Bob）时条目与 contentHashes 一并清空
    assert.equal(countOtherImageRefs(upgraded, 'user/images/ccore_images/shared.png', { charName: 'Bob', chatName: 'chat_b', slotId: 's3', imageId: 'img_b' }), 0);
    const rmB = removeImageIndexRefs(upgraded, 'user/images/ccore_images/shared.png', { charName: 'Bob', chatName: 'chat_b', slotId: 's3', imageId: 'img_b' });
    assert.deepEqual(rmB, { removed: 1, removedEntry: true, remainingRefs: 0 });
    assert.equal(upgraded.items['user/images/ccore_images/shared.png'], undefined);
    assert.equal(findPathByContentHash(upgraded, 'abc123'), '');
});

test('pruneMissingChatsInIndex removes deleted chat refs only for scanned characters and keeps shared entries', () => {
    const idx = createEmptyImageIndex();
    // Alice: c_keep 存活, c_gone 已删除；shared_ab 同时被 Bob 的 b1 引用
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/only_gone.png', charName: 'Alice', chatName: 'c_gone', mesId: 1, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/shared_ab.png', charName: 'Alice', chatName: 'c_gone', mesId: 2, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/shared_ab.png', charName: 'Bob', chatName: 'b1', mesId: 1, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/alice_ok.png', charName: 'Alice', chatName: 'c_keep.jsonl', mesId: 1, slotId: 's1' });
    upsertImageIndexRecord(idx, { path: 'user/images/ccore_images/charlie_untouched.png', charName: 'Charlie', chatName: 'ch1', mesId: 1, slotId: 's1' });

    const res = pruneMissingChatsInIndex(idx, { Alice: ['c_keep'] });
    assert.deepEqual(res, { prunedRefs: 2, removedEntries: 1 });
    assert.equal(idx.items['user/images/ccore_images/only_gone.png'], undefined);
    assert.equal(getImageIndexRefs(idx, 'user/images/ccore_images/shared_ab.png').length, 1);
    assert.equal(getImageIndexRefs(idx, 'user/images/ccore_images/shared_ab.png')[0].charName, 'Bob');
    assert.ok(idx.items['user/images/ccore_images/alice_ok.png']);
    assert.ok(idx.items['user/images/ccore_images/charlie_untouched.png']);
});

test('mergeImagePlansCore deduplicates duplicate image paths and identical empty slots', () => {
    const targetPlan = {
        source: 'ai',
        slots: [
            { slotId: 's1', anchor: { para: 0, at: 'after', quote: 'A' }, prompt: { scene: 'forest' }, images: [{ imageId: 'i1', path: 'user/images/ccore_images/dup.png' }], activeImageId: 'i1' },
            { slotId: 's2', anchor: { para: 1, at: 'after', quote: 'B' }, prompt: { scene: 'empty room' }, images: [], activeImageId: '' },
        ],
    };
    const sourcePlan = {
        source: 'ai',
        slots: [
            // 完全重复图片 -> 跳过
            { slotId: 's1', anchor: { para: 0, at: 'after', quote: 'A' }, prompt: { scene: 'forest' }, images: [{ imageId: 'ix', path: '/user/images/ccore_images/DUP.png' }], activeImageId: 'ix' },
            // 部分重复图片 -> 仅保留独有图并修正 activeImageId
            {
                slotId: 's2',
                anchor: { para: 2, at: 'after', quote: 'C' },
                prompt: { scene: 'river' },
                images: [
                    { imageId: 'i_dup', path: 'user/images/ccore_images/dup.png' },
                    { imageId: 'i_new', path: 'user/images/ccore_images/new_river.png' },
                ],
                activeImageId: 'i_dup',
            },
            // 空槽位完全重复 -> 跳过
            { slotId: 's3', anchor: { para: 1, at: 'after', quote: 'B' }, prompt: { scene: 'empty room' }, images: [], activeImageId: '' },
            // 同 scene 但有不同图片 -> 保留
            { slotId: 's4', anchor: { para: 0, at: 'after', quote: 'A' }, prompt: { scene: 'forest' }, images: [{ imageId: 'i_alt', path: 'user/images/ccore_images/forest_alt.png' }], activeImageId: 'i_alt' },
        ],
    };

    const { plan, addedCount, skippedCount } = mergeImagePlansCore(targetPlan, sourcePlan);
    assert.equal(addedCount, 2);
    assert.equal(skippedCount, 2);
    assert.deepEqual(plan.slots.map(s => s.slotId), ['s1', 's2', 's3', 's4']);
    assert.equal(plan.slots[2].images.length, 1);
    assert.equal(plan.slots[2].images[0].path, 'user/images/ccore_images/new_river.png');
    assert.equal(plan.slots[2].activeImageId, 'i_new');
    assert.equal(plan.slots[3].images[0].path, 'user/images/ccore_images/forest_alt.png');
});

test('countOtherChatSlotRefs detects shared image paths across slots, plan versions, and extras', () => {
    const sharedPath = 'user/images/ccore_images/shared_live.png';
    const soloPath = 'user/images/ccore_images/solo_live.png';
    const chatMessages = [
        {
            name: 'Alice',
            is_user: false,
            swipe_id: 0,
            ccore: {
                generators: {
                    images: {
                        0: {
                            swipe_id: 0,
                            swipes: {
                                0: {
                                    source: 'ai',
                                    slots: [
                                        { slotId: 's1', images: [{ imageId: 'im1', path: sharedPath }], activeImageId: 'im1' },
                                        { slotId: 's2', images: [{ imageId: 'im2', path: sharedPath }], activeImageId: 'im2' },
                                        { slotId: 's3', images: [{ imageId: 'im3', path: soloPath }], activeImageId: 'im3' },
                                    ],
                                },
                                1: {
                                    source: 'ai',
                                    slots: [
                                        { slotId: 's1', images: [{ imageId: 'im_v1', path: sharedPath }], activeImageId: 'im_v1' },
                                    ],
                                },
                            },
                        },
                    },
                    diary: {
                        0: {
                            swipe_id: 0,
                            swipes: {
                                0: {
                                    text: '番外',
                                    images: {
                                        swipe_id: 0,
                                        swipes: {
                                            0: {
                                                source: 'ai',
                                                slots: [
                                                    { slotId: 's1', images: [{ imageId: 'im_ex', path: sharedPath }], activeImageId: 'im_ex' },
                                                ],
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

    // 排除正文 plan 0 的 s1 后，仍应检测到正文 s2、正文 plan 1 的 s1 和番外 s1 共 3 处引用
    assert.equal(
        countOtherChatSlotRefs(chatMessages, sharedPath, { mesId: 0, outerSwipeId: 0, planSwipeId: 0, slotId: 's1', extraGenName: '' }),
        3,
    );
    // 排除正文 plan 0 整版后，仍应检测到正文 plan 1 与番外共 2 处引用
    assert.equal(
        countOtherChatSlotRefs(chatMessages, sharedPath, { mesId: 0, outerSwipeId: 0, planSwipeId: 0, extraGenName: '' }),
        2,
    );
    // 排除番外 plan 0 后，仍应检测到正文 3 处引用
    assert.equal(
        countOtherChatSlotRefs(chatMessages, sharedPath, { mesId: 0, outerSwipeId: 0, planSwipeId: 0, extraGenName: 'diary', extraVersionId: 0 }),
        3,
    );
    // 独有图片排除自身后应为 0
    assert.equal(
        countOtherChatSlotRefs(chatMessages, soloPath, { mesId: 0, outerSwipeId: 0, planSwipeId: 0, slotId: 's3', extraGenName: '' }),
        0,
    );
});

test('archived image records persist through normalize, exclude orphans, and clean contentHashes safely', () => {
    const idx = createEmptyImageIndex();
    assert.ok(upsertArchivedImageRecord(idx, {
        path: '/user/images/ccore_images/arch_old.png',
        label: '旧图',
        prompt: '1girl, night sky',
        source: 'chatu8',
        category: 'chat',
        yushe: 'Warm',
        createdAt: 1000,
        sizeBytes: 2048,
        originalPath: 'user/images/chatu8/old.png',
    }));
    assert.ok(upsertArchivedImageRecord(idx, {
        path: 'user/images/ccore_images/arch_new.png',
        label: '新图',
        prompt: '1boy, cafe',
        createdAt: 2000,
    }));
    assert.ok(upsertArchivedImageRecord(idx, {
        path: 'user/images/ccore_images/shared_with_chat.png',
        label: '共享图',
        createdAt: 1500,
    }));
    upsertImageIndexRecord(idx, {
        path: 'user/images/ccore_images/shared_with_chat.png',
        charName: 'Alice',
        chatName: 'c1',
        mesId: 0,
        slotId: 's1',
    });
    setContentHashMapping(idx, 'h_old', 'user/images/ccore_images/arch_old.png');
    setContentHashMapping(idx, 'h_shared', 'user/images/ccore_images/shared_with_chat.png');

    const norm = normalizeImageIndex(idx);
    const list = listArchivedImages(norm);
    assert.deepEqual(
        list.map(x => x.path),
        [
            'user/images/ccore_images/arch_new.png',
            'user/images/ccore_images/shared_with_chat.png',
            'user/images/ccore_images/arch_old.png',
        ],
    );
    assert.equal(list[2].prompt, '1girl, night sky');
    assert.equal(list[2].yushe, 'Warm');

    // 孤立图检测不应误报归档图片
    const orphans = computeOrphanDiskImages(
        [
            'user/images/ccore_images/arch_old.png',
            'user/images/ccore_images/arch_new.png',
            'user/images/ccore_images/truly_orphan.png',
        ],
        { index: norm },
    );
    assert.deepEqual(orphans, ['user/images/ccore_images/truly_orphan.png']);

    // 删除未共享的归档图 -> 同步清理 contentHashes；删除共享的归档图 -> 保留 contentHashes
    assert.equal(removeArchivedImageRecords(norm, ['user/images/ccore_images/arch_old.png']), 1);
    assert.equal(findPathByContentHash(norm, 'h_old'), '');
    assert.equal(removeArchivedImageRecords(norm, ['user/images/ccore_images/shared_with_chat.png']), 1);
    assert.equal(findPathByContentHash(norm, 'h_shared'), 'user/images/ccore_images/shared_with_chat.png');
    assert.equal(listArchivedImages(norm).length, 1);
});

test('batchSetImageIndexPreset updates items/refs/archived and replaceChatImagesInIndex preserves backfilled presetId', () => {
    const idx = createEmptyImageIndex();
    upsertImageIndexRecord(idx, {
        path: 'user/images/ccore_images/legacy_1.png',
        charName: 'Alice',
        chatName: 'c1',
        mesId: 1,
        slotId: 's1',
        imageId: 'im1',
        presetId: '',
    });
    upsertImageIndexRecord(idx, {
        path: 'user/images/ccore_images/has_preset.png',
        charName: 'Alice',
        chatName: 'c1',
        mesId: 2,
        slotId: 's2',
        imageId: 'im2',
        presetId: 'preset_old',
    });
    upsertArchivedImageRecord(idx, {
        path: 'user/images/ccore_images/arch_no_preset.png',
        prompt: '1girl',
        yushe: '',
    });

    // overwrite=false 不覆盖已有 presetId
    const resKeep = batchSetImageIndexPreset(
        idx,
        [
            'user/images/ccore_images/legacy_1.png',
            'user/images/ccore_images/has_preset.png',
            'user/images/ccore_images/arch_no_preset.png',
            'user/images/ccore_images/missing.png',
        ],
        'preset_new',
        { overwrite: false },
    );
    assert.deepEqual(resKeep, { updated: 2, matched: 3 });
    assert.equal(idx.items['user/images/ccore_images/legacy_1.png'].presetId, 'preset_new');
    assert.equal(idx.items['user/images/ccore_images/legacy_1.png'].refs[0].presetId, 'preset_new');
    assert.equal(idx.items['user/images/ccore_images/has_preset.png'].presetId, 'preset_old');
    assert.equal(idx.archived['user/images/ccore_images/arch_no_preset.png'].yushe, 'preset_new');

    // overwrite=true 允许覆盖
    const resOv = batchSetImageIndexPreset(idx, ['user/images/ccore_images/has_preset.png'], 'preset_override', { overwrite: true });
    assert.deepEqual(resOv, { updated: 1, matched: 1 });
    assert.equal(idx.items['user/images/ccore_images/has_preset.png'].presetId, 'preset_override');

    // 重扫旧聊天（presetId 为空）时应保留已补录 presetId
    replaceChatImagesInIndex(idx, {
        charName: 'Alice',
        chatName: 'c1',
        items: [
            { path: 'user/images/ccore_images/legacy_1.png', mesId: 1, slotId: 's1', imageId: 'im1', presetId: '' },
            { path: 'user/images/ccore_images/has_preset.png', mesId: 2, slotId: 's2', imageId: 'im2', presetId: '' },
        ],
    });
    assert.equal(idx.items['user/images/ccore_images/legacy_1.png'].presetId, 'preset_new');
    assert.equal(idx.items['user/images/ccore_images/has_preset.png'].presetId, 'preset_override');
});

console.log(`\nAll ${passed} image-index & merge checks passed.`);
