// scripts/verify_image_extra.mjs
// 纯逻辑验证：番外版本内嵌配图桶（extraImageBucketCore.js）与媒体收集/阅读流分槽（ccoreMediaCore.js）。
// 运行：node scripts/verify_image_extra.mjs

import assert from 'node:assert/strict';
import {
    getExtraImagePlanIdsFromVersion,
    readExtraImagePlanFromVersion,
    getActiveExtraImagePlanFromVersion,
    writeExtraImagePlanOnVersion,
    appendExtraImagePlanOnVersion,
    setActiveExtraImagePlanOnVersion,
    deleteExtraImagePlanOnVersion,
} from '../src/services/image/extraImageBucketCore.js';
import {
    collectChatCcoreImages,
    buildCcoreReadFloors,
} from '../src/services/image/ccoreMediaCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('legacy string extra version upgrades cleanly on writeExtraImagePlanOnVersion and preserves text', () => {
    const legacy = '番外正文第一段。\n\n番外正文第二段。';
    const next = writeExtraImagePlanOnVersion(legacy, 0, {
        source: 'manual',
        slots: [
            {
                slotId: 's1',
                anchor: { para: 0, at: 'after', quote: '第一段' },
                prompt: { scene: 'moonlit rooftop', size: '832x1216', characters: [] },
                images: [{ imageId: 'im_1', path: 'ccore_images/extra_1.png', createdAt: 100 }],
                activeImageId: 'im_1',
            },
        ],
    });

    assert.equal(next.text, legacy);
    assert.deepEqual(getExtraImagePlanIdsFromVersion(next), [0]);
    const active = getActiveExtraImagePlanFromVersion(next);
    assert.equal(active?.planSwipeId, 0);
    assert.equal(active?.plan?.slots?.length, 1);
    assert.equal(active?.plan?.slots?.[0]?.images?.[0]?.path, 'ccore_images/extra_1.png');
});

test('object extra version preserves text & all metadata across append, switch, overwrite, and delete', () => {
    const orig = {
        text: '深夜咖啡馆里的对话。',
        promptIds: ['p_extra_1'],
        floorAnchor: 'v2-anchor',
        refs: [{ genName: '日记', mesId: 2 }],
        externalRefs: [{ title: '设定' }],
        createdAt: 1700000000000,
    };

    const app0 = appendExtraImagePlanOnVersion(orig, {
        source: 'ai',
        slots: [
            { slotId: 's1', anchor: { para: 0 }, prompt: { scene: 'cafe, rain' }, images: [] },
        ],
    });
    assert.equal(app0.planSwipeId, 0);

    const app1 = appendExtraImagePlanOnVersion(app0.versionObj, {
        source: 'manual',
        slots: [
            { slotId: 's1', anchor: { para: 0 }, prompt: { scene: 'cafe, warm lamp' }, images: [] },
        ],
    });
    assert.equal(app1.planSwipeId, 1);
    assert.deepEqual(getExtraImagePlanIdsFromVersion(app1.versionObj), [0, 1]);
    assert.equal(getActiveExtraImagePlanFromVersion(app1.versionObj)?.planSwipeId, 1);

    // 切换回方案 0
    const switched = setActiveExtraImagePlanOnVersion(app1.versionObj, 0);
    assert.ok(switched);
    assert.equal(getActiveExtraImagePlanFromVersion(switched)?.planSwipeId, 0);
    assert.equal(readExtraImagePlanFromVersion(switched, 0)?.slots?.[0]?.prompt?.scene, 'cafe, rain');

    // 验证元信息与正文完整保留
    assert.equal(switched.text, orig.text);
    assert.deepEqual(switched.promptIds, orig.promptIds);
    assert.equal(switched.floorAnchor, orig.floorAnchor);
    assert.deepEqual(switched.refs, orig.refs);
    assert.deepEqual(switched.externalRefs, orig.externalRefs);
    assert.equal(switched.createdAt, orig.createdAt);

    // 删除方案 0 后激活回到 1；删除最后一个方案后应清除 images 字段但保留元信息
    const del0 = deleteExtraImagePlanOnVersion(switched, 0);
    assert.equal(del0.deleted, true);
    assert.deepEqual(getExtraImagePlanIdsFromVersion(del0.versionObj), [1]);

    const del1 = deleteExtraImagePlanOnVersion(del0.versionObj, 1);
    assert.equal(del1.deleted, true);
    assert.equal(del1.versionObj.images, undefined);
    assert.equal(del1.versionObj.text, orig.text);
    assert.deepEqual(del1.versionObj.promptIds, orig.promptIds);
});

test('collectChatCcoreImages and buildCcoreReadFloors handle main-body + side-story slots on the same floor without collision', () => {
    const mockChat = [
        { name: 'User', is_user: true, mes: 'Hi' },
        {
            name: 'Alice',
            is_user: false,
            swipe_id: 0,
            ccore: {
                generators: {
                    modules: {},
                    images: {
                        '0': {
                            swipe_id: 0,
                            swipes: {
                                '0': {
                                    source: 'ai',
                                    slots: [
                                        {
                                            slotId: 's1',
                                            prompt: { scene: 'main corridor', characters: [] },
                                            activeImageId: 'main_a',
                                            images: [
                                                { imageId: 'main_a', path: 'ccore_images/main_a.png', createdAt: 10 },
                                            ],
                                        },
                                    ],
                                },
                            },
                        },
                    },
                    日记: {
                        '0': {
                            swipe_id: 0,
                            swipes: {
                                '0': '老旧纯文本版本（无配图）',
                                '1': {
                                    text: '番外正文',
                                    images: {
                                        swipe_id: 0,
                                        swipes: {
                                            '0': {
                                                source: 'ai',
                                                slots: [
                                                    {
                                                        slotId: 's1',
                                                        prompt: { scene: 'secret garden', characters: [] },
                                                        activeImageId: 'extra_b',
                                                        images: [
                                                            { imageId: 'extra_b', path: 'ccore_images/extra_b.png', createdAt: 20 },
                                                        ],
                                                    },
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

    const collected = collectChatCcoreImages(mockChat, {
        chatId: 'c1',
        chatName: '测试对话',
        characterName: 'Alice',
    });

    assert.equal(collected.length, 2);
    const mainItem = collected.find(x => !x.extraGenName);
    const extraItem = collected.find(x => x.extraGenName === '日记');
    assert.ok(mainItem);
    assert.ok(extraItem);
    assert.equal(extraItem.extraVersionId, 1);
    assert.equal(extraItem.speaker, 'Alice · 番外:日记');
    assert.equal(extraItem.path, 'ccore_images/extra_b.png');

    const floors = buildCcoreReadFloors(collected, { onlyCurrent: true, floorOrder: 'asc' });
    assert.equal(floors.length, 1);
    assert.equal(floors[0].floor, 1);
    assert.equal(floors[0].speaker, 'Alice');
    assert.equal(floors[0].slots.length, 2);
    assert.equal(floors[0].slots[0].promptSummary, 'main corridor');
    assert.equal(floors[0].slots[1].promptSummary, '[番外:日记] secret garden');
});

console.log(`\nAll ${passed} extra-image checks passed.`);
