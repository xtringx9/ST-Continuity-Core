// scripts/verify_image_chatu8_dedup.mjs
// 纯逻辑验证：智绘姬已迁移重复图查重与安全清理核心（零 ST 依赖）。
// 运行：node scripts/verify_image_chatu8_dedup.mjs

import assert from 'node:assert/strict';
import {
    isInsideCcoreImages,
    formatByteSize,
    isHashMatchingMode,
    computeFnvFingerprintFromBytes,
    filterValidCcoreHashMap,
    extractChatu8ImageCandidates,
    removeChatu8CandidateFromConfig,
} from '../src/services/image/chatu8DedupCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('isInsideCcoreImages protects ccore_images paths across slashes and casing', () => {
    assert.equal(isInsideCcoreImages('user/images/ccore_images/a.png'), true);
    assert.equal(isInsideCcoreImages('/user/images/ccore_images/a.png'), true);
    assert.equal(isInsideCcoreImages('user\\images\\CCORE_IMAGES\\b.webp'), true);
    assert.equal(isInsideCcoreImages('ccore_images/c.jpg'), true);
    assert.equal(isInsideCcoreImages('user/images/chatu8_images/a.png'), false);
    assert.equal(isInsideCcoreImages('user/images/ccore_images_other/a.png'), false);
    assert.equal(isInsideCcoreImages(''), false);
});

test('formatByteSize formats B, KB, MB, and GB cleanly', () => {
    assert.equal(formatByteSize(0), '0 B');
    assert.equal(formatByteSize(512), '512 B');
    assert.equal(formatByteSize(2048), '2.0 KB');
    assert.equal(formatByteSize(5 * 1024 * 1024), '5.00 MB');
    assert.equal(formatByteSize(1.5 * 1024 * 1024 * 1024), '1.50 GB');
});

test('filterValidCcoreHashMap keeps only live disk files and lists unhashed paths', () => {
    const res = filterValidCcoreHashMap(
        {
            AAA: '/user/images/ccore_images/live1.png',
            bbb: 'user/images/ccore_images/deleted_stale.png',
            ccc: 'user/images/ccore_images/live1.png',
        },
        [
            'user/images/ccore_images/live1.png',
            'user/images/ccore_images/unhashed2.png',
        ],
    );
    assert.equal(res.hashToPath.get('aaa'), 'user/images/ccore_images/live1.png');
    assert.equal(res.hashToPath.get('bbb'), undefined);
    assert.equal(res.hashToPath.get('ccc'), 'user/images/ccore_images/live1.png');
    assert.deepEqual(res.unhashedDiskPaths, ['user/images/ccore_images/unhashed2.png']);
});

test('extractChatu8ImageCandidates groups duplicate chat paths, labels config refs, and skips ccore_images', () => {
    const chatu8Cfg = {
        jiuguanStorage: {
            m1: {
                change: '1girl, forest, sunlight',
                index: 0,
                images: [
                    { path: '/user/images/chatu8/c1.png', thumbnail_path: 'user/images/chatu8/c1_t.jpg', uuid: 'u1', date: 1000, genParams: { yushe: 'StyleA' } },
                    { path: 'user/images/ccore_images/protected.png', uuid: 'u_prot' },
                ],
            },
            m2: {
                change: 'another prompt',
                index: 0,
                images: [
                    { path: 'user/images/chatu8/c1.png', thumbnail_path: 'user/images/chatu8/c1_t.jpg', uuid: 'u2', date: 2500 },
                ],
            },
        },
        configImageStorage: {
            cfg_1: { path: 'user/images/chatu8_cfg/char1.png', date: 3000 },
            cfg_prot: { path: 'user/images/ccore_images/char_prot.png' },
        },
        characterPresets: {
            Alice: { photoImageIds: ['cfg_1'] },
        },
        outfitPresets: {
            Uniform: { photoImageIds: ['cfg_1'] },
        },
        yushe: {
            WarmStyle: { previewImageId: 'cfg_1' },
        },
    };

    const { candidates, stats } = extractChatu8ImageCandidates(chatu8Cfg);
    assert.deepEqual(stats, { chatCount: 1, configCount: 1, skippedCcorePath: 2 });
    const chatCand = candidates.find(c => c.kind === 'chat');
    assert.equal(chatCand.path, 'user/images/chatu8/c1.png');
    assert.deepEqual(chatCand.thumbnailPaths, ['user/images/chatu8/c1_t.jpg']);
    assert.deepEqual(chatCand.md5Keys, ['m1', 'm2']);
    assert.deepEqual(chatCand.uuids, ['u1', 'u2']);
    assert.equal(chatCand.prompt, '1girl, forest, sunlight');
    assert.equal(chatCand.date, 2500);
    assert.equal(chatCand.yushe, 'StyleA');

    const cfgCand = candidates.find(c => c.kind === 'config');
    assert.equal(cfgCand.configId, 'cfg_1');
    assert.deepEqual(cfgCand.refLabels, ['角色:Alice', '服装:Uniform', '画风:WarmStyle']);
    assert.equal(cfgCand.date, 3000);
});

test('removeChatu8CandidateFromConfig cleans chat & config refs cleanly and never returns ccore_images paths', () => {
    const chatu8Cfg = {
        jiuguanStorage: {
            only_one: {
                index: 0,
                images: [
                    { path: 'user/images/chatu8/dup.png', thumbnail_path: 'user/images/chatu8/dup_t.jpg' },
                ],
            },
            multi: {
                index: 1,
                images: [
                    { path: 'user/images/chatu8/keep.png' },
                    { path: 'user/images/chatu8/dup.png', thumbnail_path: 'user/images/ccore_images/never_delete.png' },
                ],
            },
        },
        configImageStorage: {
            cfg_1: { path: 'user/images/chatu8_cfg/dup_cfg.png' },
        },
        characterPresets: {
            Alice: { photoImageIds: ['cfg_keep', 'cfg_1'], selectedPhotoIndex: 1 },
        },
        outfitPresets: {
            Uniform: { photoImageIds: ['cfg_1'], currentPhotoIndex: 0 },
        },
        yushe: {
            WarmStyle: { previewImageId: 'cfg_1' },
        },
    };

    const chatRes = removeChatu8CandidateFromConfig(chatu8Cfg, {
        kind: 'chat',
        path: 'user/images/chatu8/dup.png',
        md5Keys: ['only_one', 'multi'],
    });
    assert.equal(chatRes.removedChatRefs, 2);
    assert.equal(chatu8Cfg.jiuguanStorage.only_one, undefined);
    assert.equal(chatu8Cfg.jiuguanStorage.multi.images.length, 1);
    assert.equal(chatu8Cfg.jiuguanStorage.multi.index, 0);
    assert.deepEqual(chatRes.pathsToDelete, [
        'user/images/chatu8/dup.png',
        'user/images/chatu8/dup_t.jpg',
    ]);

    const cfgRes = removeChatu8CandidateFromConfig(chatu8Cfg, {
        kind: 'config',
        configId: 'cfg_1',
    });
    assert.equal(cfgRes.removedConfigEntry, true);
    assert.equal(cfgRes.removedPresetRefs, 3);
    assert.equal(chatu8Cfg.configImageStorage.cfg_1, undefined);
    assert.deepEqual(chatu8Cfg.characterPresets.Alice.photoImageIds, ['cfg_keep']);
    assert.equal(chatu8Cfg.characterPresets.Alice.selectedPhotoIndex, 0);
    assert.deepEqual(chatu8Cfg.outfitPresets.Uniform.photoImageIds, []);
    assert.equal(chatu8Cfg.yushe.WarmStyle.previewImageId, undefined);
    assert.deepEqual(cfgRes.pathsToDelete, ['user/images/chatu8_cfg/dup_cfg.png']);
});

test('computeFnvFingerprintFromBytes and hashMode filter match Chatu8ChatMigrator cache format', () => {
    const sample = new Uint8Array([1, 2, 3, 4, 255, 0, 42]);
    const fp1 = computeFnvFingerprintFromBytes(sample);
    const fp2 = computeFnvFingerprintFromBytes(sample);
    assert.equal(fp1, fp2);
    assert.match(fp1, /^fnv:7:[0-9a-f]{16}$/);

    // Verify exact parity with Chatu8ChatMigrator's formula
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < sample.length; i++) {
        h1 ^= sample[i];
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= sample[i] ^ (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    }
    const expected = `fnv:${sample.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
    assert.equal(fp1, expected);

    const sha = 'a'.repeat(64);
    assert.equal(isHashMatchingMode(sha, 'sha256'), true);
    assert.equal(isHashMatchingMode(fp1, 'sha256'), false);
    assert.equal(isHashMatchingMode(fp1, 'fnv'), true);
    assert.equal(isHashMatchingMode(sha, 'fnv'), false);

    const filteredFnv = filterValidCcoreHashMap(
        {
            [sha]: 'user/images/ccore_images/from_https.png',
            [fp1]: 'user/images/ccore_images/from_http.png',
        },
        [
            'user/images/ccore_images/from_https.png',
            'user/images/ccore_images/from_http.png',
        ],
        { hashMode: 'fnv' },
    );
    assert.equal(filteredFnv.hashToPath.get(fp1), 'user/images/ccore_images/from_http.png');
    assert.equal(filteredFnv.hashToPath.get(sha), undefined);
    assert.deepEqual(filteredFnv.unhashedDiskPaths, ['user/images/ccore_images/from_https.png']);
});

console.log(`\nAll ${passed} chatu8 dedup checks passed.`);
