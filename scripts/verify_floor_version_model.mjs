// M0 回归验证：统一版本对象模型、兼容读取、写保护、合并搬运、显式迁移与特殊 generator 过滤。
// 运行：node scripts/verify_floor_version_model.mjs

import {
    GENERATORS_KEY,
    CONTENT_KEY,
    ACTIVE_KEY,
    META_KEY,
    MODULE_GEN_NAME,
    IMAGE_GEN_NAME,
    isSpecialGenerator,
    kindOfGenerator,
    isVersionObject,
    extractVersionText,
    extractVersionMeta,
    normalizeVersionEntry,
    writeVersionTextOnNode,
    writeVersionMetaOnNode,
    writeVersionObjectOnNode,
    appendVersionOnNode,
    deleteVersionOnNode,
    mergeGeneratorBag,
    readGeneratorTextFromMessage,
    inspectLegacyGeneratorData,
    migrateGeneratorNode,
} from '../src/core/floorVersionModel.js';
import { validateGeneratorConfig } from '../src/config/generatorConfigTemplate.js';

let failures = 0;
function assert(cond, msg) {
    if (cond) console.log('✅ PASS:', msg);
    else {
        console.error('❌ FAIL:', msg);
        failures++;
    }
}

function assertDeepEqual(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        console.log('✅ PASS:', msg);
    } else {
        console.error(`❌ FAIL: ${msg}\n  actual:   ${a}\n  expected: ${e}`);
        failures++;
    }
}

// ============================================================
// 1. 特殊 generator 判定与配置校验
// ============================================================
assert(isSpecialGenerator(MODULE_GEN_NAME) === true, "isSpecialGenerator('modules') 为 true");
assert(isSpecialGenerator(IMAGE_GEN_NAME) === true, "isSpecialGenerator('images') 为 true");
assert(isSpecialGenerator('side_scene') === false, "isSpecialGenerator('side_scene') 为 false");
assert(isSpecialGenerator('') === false && isSpecialGenerator(null) === false, '空值/非字符串返回 false');
assert(kindOfGenerator('modules') === 'modules', "kindOfGenerator('modules') === 'modules'");
assert(kindOfGenerator('images') === 'images', "kindOfGenerator('images') === 'images'");
assert(kindOfGenerator('side_scene') === 'generator', "kindOfGenerator('side_scene') === 'generator'");

const v1 = validateGeneratorConfig({
    generators: [{ id: 1, name: 'images', displayName: '配图' }],
});
assert(v1.isValid === false && v1.errors.some(e => e.includes('images')), 'validateGeneratorConfig 拒绝保留名称 images');

const v2 = validateGeneratorConfig({
    generators: [{ id: 1, name: 'modules', displayName: '模块' }],
});
assert(v2.isValid === false && v2.errors.some(e => e.includes('modules')), 'validateGeneratorConfig 拒绝保留名称 modules');

const v3 = validateGeneratorConfig({
    generators: [{ id: 1, name: 'side_scene', displayName: '小剧场' }],
});
assert(v3.isValid === true, 'validateGeneratorConfig 放行普通 generator 名称');

// ============================================================
// 2. 旧格式兼容读取（string + 平行 meta）
// ============================================================
const legacyNode = {
    swipe_id: 1,
    swipes: {
        '0': '旧版文本0',
        '1': '旧版文本1',
    },
    meta: {
        '1': {
            promptIds: ['p1'],
            floorAnchor: 'current',
            floorAnchorFloor: 5,
            refs: [{ generatorName: 'side', mesId: 4, versionId: 0 }],
        },
    },
};

assert(extractVersionText('纯字符串') === '纯字符串', 'extractVersionText 兼容旧字符串');
assert(extractVersionText({ text: '对象文本', createdAt: 1 }) === '对象文本', 'extractVersionText 读新版本对象');
assert(extractVersionText(null) === '', 'extractVersionText 处理 null');
assert(isVersionObject({ text: '' }) === true && isVersionObject('abc') === false, 'isVersionObject 区分对象与字符串');

assertDeepEqual(
    extractVersionMeta(legacyNode, 1),
    { promptIds: ['p1'], floorAnchor: 'current', floorAnchorFloor: 5, refs: [{ generatorName: 'side', mesId: 4, versionId: 0 }] },
    'extractVersionMeta 兼容读取旧平行 meta',
);
assert(extractVersionMeta(legacyNode, 0) === null, '无 meta 时 extractVersionMeta 返回 null');

const msgModern = {
    swipe_id: 0,
    ccore: {
        [GENERATORS_KEY]: {
            modules: {
                '0': {
                    [ACTIVE_KEY]: 1,
                    [CONTENT_KEY]: {
                        '0': { text: '[A|x:1]', createdAt: 100 },
                        '1': { text: '[A|x:2]', createdAt: 200 },
                    },
                },
            },
        },
    },
};
assert(readGeneratorTextFromMessage(msgModern) === '[A|x:2]', 'readGeneratorTextFromMessage 读取新格式激活版本');

const msgLegacyExtra = {
    swipe_id: 2,
    extra: {
        ccore: {
            generators: {
                modules: {
                    '0': { swipe_id: 0, swipes: { '0': '[Legacy|k:v]' } },
                },
            },
        },
    },
};
assert(
    readGeneratorTextFromMessage(msgLegacyExtra, MODULE_GEN_NAME, { fallbackOuterZero: true }) === '[Legacy|k:v]',
    'readGeneratorTextFromMessage 兼容 extra.ccore 与 fallbackOuterZero',
);

// ============================================================
// 3. 写保护（改文本不丢 images / meta / createdAt / slots）
// ============================================================
const fakeImageBucket = {
    swipe_id: 0,
    swipes: {
        '0': { text: 'raw plan', source: 'ai', createdAt: 111, slots: [{ slotId: 's1' }] },
    },
};
const protectedNode = {
    swipe_id: 0,
    swipes: {
        '0': {
            text: '原番外正文',
            promptIds: ['p_extra'],
            floorAnchor: 3,
            floorAnchorFloor: 3,
            refs: [{ generatorName: 'other', mesId: 2, versionId: 0 }],
            externalRefs: [{ kind: 'moduleData', charName: 'A', chatFile: 'c.jsonl' }],
            createdAt: 1700000000000,
            images: fakeImageBucket,
            slots: [{ slotId: 'direct_slot' }],
        },
    },
};
assert(writeVersionTextOnNode(protectedNode, 0, '改写后的番外正文') === true, 'writeVersionTextOnNode 成功');
assert(protectedNode.swipes['0'].text === '改写后的番外正文', 'writeVersionTextOnNode 更新 text');
assert(protectedNode.swipes['0'].createdAt === 1700000000000, 'writeVersionTextOnNode 保留 createdAt');
assertDeepEqual(protectedNode.swipes['0'].images, fakeImageBucket, 'writeVersionTextOnNode 完整保留同级 images');
assertDeepEqual(protectedNode.swipes['0'].promptIds, ['p_extra'], 'writeVersionTextOnNode 完整保留 promptIds');
assert(protectedNode.swipes['0'].floorAnchor === 3 && protectedNode.swipes['0'].floorAnchorFloor === 3, 'writeVersionTextOnNode 保留楼层锚点');
assert(protectedNode.swipes['0'].refs.length === 1 && protectedNode.swipes['0'].externalRefs.length === 1, 'writeVersionTextOnNode 保留 refs/externalRefs');
assertDeepEqual(protectedNode.swipes['0'].slots, [{ slotId: 'direct_slot' }], 'writeVersionTextOnNode 保留 slots');

// 编辑旧格式某版本时平滑升级并清掉该 id 的旧 meta（若全部清空则删除顶层 meta）
const partialLegacyNode = {
    swipe_id: 0,
    swipes: { '0': '旧文本' },
    meta: { '0': { promptIds: ['p0'] } },
};
writeVersionTextOnNode(partialLegacyNode, 0, '新文本');
assert(isVersionObject(partialLegacyNode.swipes['0']), '旧字符串编辑后升级为版本对象');
assert(partialLegacyNode.swipes['0'].text === '新文本', '升级后保留新文本');
assertDeepEqual(partialLegacyNode.swipes['0'].promptIds, ['p0'], '升级时合并旧 meta');
assert(!('meta' in partialLegacyNode), '最后一个旧 meta 清理后移除顶层 meta');

// ============================================================
// 4. writeVersionMetaOnNode（替换 meta 且保留正文与配图）
// ============================================================
assert(writeVersionMetaOnNode(protectedNode, 99, { promptIds: ['x'] }) === false, '版本不存在时 writeVersionMetaOnNode 返回 false');
assert(
    writeVersionMetaOnNode(protectedNode, 0, { promptIds: ['p_new'] }) === true,
    'writeVersionMetaOnNode 替换存在的版本 meta',
);
assert(protectedNode.swipes['0'].text === '改写后的番外正文', 'writeVersionMetaOnNode 保留 text');
assert(protectedNode.swipes['0'].createdAt === 1700000000000, 'writeVersionMetaOnNode 保留 createdAt');
assertDeepEqual(protectedNode.swipes['0'].images, fakeImageBucket, 'writeVersionMetaOnNode 保留 images');
assertDeepEqual(protectedNode.swipes['0'].promptIds, ['p_new'], 'writeVersionMetaOnNode 写入新 promptIds');
assert(!('floorAnchor' in protectedNode.swipes['0']) && !('refs' in protectedNode.swipes['0']), 'writeVersionMetaOnNode 清除旧 meta 键');

// ============================================================
// 5. appendVersionOnNode 与 deleteVersionOnNode
// ============================================================
const appendNode = {
    swipe_id: 0,
    swipes: { '0': { text: 'v0', createdAt: 1 } },
    meta: { '1': { promptIds: ['stale_reuse_meta'] } }, // 模拟曾经删除过 id=1 的残留孤儿 meta
};
const id1 = appendVersionOnNode(appendNode, 'v1', { promptIds: ['fresh'] });
assert(id1 === 1 && appendNode.swipe_id === 1, 'appendVersionOnNode 自增 id 并激活');
assert(appendNode.swipes['1'].text === 'v1' && typeof appendNode.swipes['1'].createdAt === 'number', 'appendVersionOnNode 写为统一版本对象');
assertDeepEqual(appendNode.swipes['1'].promptIds, ['fresh'], 'appendVersionOnNode 内联写入 meta');
assert(!('meta' in appendNode), 'appendVersionOnNode 清理复用 id 上残留的旧 meta');

const id2 = appendVersionOnNode(appendNode, {
    text: '<image>plan</image>',
    source: 'ai',
    slots: [{ slotId: 's1' }],
});
assert(id2 === 2 && appendNode.swipes['2'].source === 'ai' && appendNode.swipes['2'].slots.length === 1, 'appendVersionOnNode 支持直接追加 ImagePlan 对象');

assert(deleteVersionOnNode(appendNode, 2) === true, 'deleteVersionOnNode 删除当前激活版本');
assert(appendNode.swipe_id === 1 && !('2' in appendNode.swipes), '删除激活版本后指针回退至剩余最大版本 1');
assert(deleteVersionOnNode(appendNode, 999) === false, '删除不存在版本返回 false');

// ============================================================
// 6. mergeGeneratorBag（重命名合并：旧+新混合，随版本搬运 meta 与 images）
// ============================================================
const dstBag = {
    '0': {
        swipe_id: 0,
        swipes: { '0': '目标旧文本' },
        meta: { '0': { promptIds: ['dst_p0'] } },
    },
};
const srcBag = {
    '0': {
        swipe_id: 1,
        swipes: {
            '0': '源旧文本',
            '1': { text: '源新文本', promptIds: ['src_p1'], images: fakeImageBucket, createdAt: 555 },
        },
        meta: {
            '0': { promptIds: ['src_p0'] },
        },
    },
    '1': {
        swipe_id: 0,
        swipes: { '0': { text: '独立外层', createdAt: 666 } },
    },
};
const mergedBag = mergeGeneratorBag(dstBag, srcBag);
assert(!('meta' in mergedBag['0']), 'mergeGeneratorBag 合并后不留顶层 meta');
assert(mergedBag['0'].swipe_id === 0, 'mergeGeneratorBag 保留目标激活指针');
assertDeepEqual(
    extractVersionMeta(mergedBag['0'], 0),
    { promptIds: ['dst_p0'] },
    'mergeGeneratorBag 保留目标版本元信息',
);
assertDeepEqual(
    extractVersionMeta(mergedBag['0'], 1),
    { promptIds: ['src_p0'] },
    'mergeGeneratorBag 搬运源旧格式 meta 到新 id 1',
);
assertDeepEqual(
    mergedBag['0'].swipes['2'].images,
    fakeImageBucket,
    'mergeGeneratorBag 随版本搬运 images 到新 id 2',
);
assert(mergedBag['1'].swipes['0'].text === '独立外层', 'mergeGeneratorBag 补全目标缺失的外层节点');

// ============================================================
// 7. inspectLegacyGeneratorData 与 migrateGeneratorNode（幂等 + 只读扫描）
// ============================================================
const chatMessages = [
    {
        swipe_id: 0,
        ccore: {
            generators: {
                modules: {
                    '0': { swipe_id: 0, swipes: { '0': '[M|a:1]' } },
                },
                side_scene: {
                    '0': {
                        swipe_id: 1,
                        swipes: {
                            '0': '旧番外0',
                            '1': { text: '半新番外1', createdAt: 888, images: fakeImageBucket },
                        },
                        meta: {
                            '0': { promptIds: ['p0'] },
                            '1': { promptIds: ['p1'] },
                        },
                    },
                },
            },
        },
    },
    {
        swipe_id: 0,
        ccore: {
            generators: {
                modules: {
                    '0': { swipe_id: 0, swipes: { '0': { text: '[Already|new:1]', createdAt: 999 } } },
                },
            },
        },
    },
];

const beforeSnapshot = JSON.stringify(chatMessages);
const stats = inspectLegacyGeneratorData(chatMessages);
assert(JSON.stringify(chatMessages) === beforeSnapshot, 'inspectLegacyGeneratorData 不修改原数据');
assertDeepEqual(
    stats,
    { totalFloors: 2, legacyFloors: 1, legacyNodes: 2, legacyVersions: 2, legacyMetaNodes: 1 },
    'inspectLegacyGeneratorData 精确统计旧楼层/节点/版本/meta 数',
);

const mig1 = migrateGeneratorNode(chatMessages[0].ccore.generators.side_scene['0']);
assert(mig1.changed === true && mig1.convertedVersions === 1 && mig1.removedMeta === true, 'migrateGeneratorNode 报告准确迁移计数');
assert(!('meta' in mig1.node), 'migrateGeneratorNode 移除顶层 meta');
assert(mig1.node.swipes['0'].text === '旧番外0', '迁移后保留旧文本');
assert(!('createdAt' in mig1.node.swipes['0']), '迁移不伪造未知 createdAt');
assertDeepEqual(mig1.node.swipes['0'].promptIds, ['p0'], '迁移合并旧 meta 到 swipes[0]');
assert(mig1.node.swipes['1'].createdAt === 888, '迁移保留已有 createdAt');
assertDeepEqual(mig1.node.swipes['1'].promptIds, ['p1'], '迁移合并残余 meta 到已有对象 swipes[1]');
assertDeepEqual(mig1.node.swipes['1'].images, fakeImageBucket, '迁移完整保留 images');

const mig2 = migrateGeneratorNode(mig1.node);
assert(mig2.changed === false && mig2.convertedVersions === 0 && mig2.removedMeta === false, 'migrateGeneratorNode 二次执行幂等');

// ============================================================
// 8. writeVersionObjectOnNode 校验
// ============================================================
const imgNode = { swipe_id: 0, swipes: {} };
assert(writeVersionObjectOnNode(imgNode, 0, { text: 'plan', source: 'ai', slots: [] }) === true, 'writeVersionObjectOnNode 写入新版本对象');
assert(typeof imgNode.swipes['0'].createdAt === 'number' && imgNode.swipes['0'].source === 'ai', 'writeVersionObjectOnNode 自动补 createdAt 并保留 source/slots');

console.log(`\n完成：共 ${failures} 项失败`);
process.exit(failures > 0 ? 1 : 0);
