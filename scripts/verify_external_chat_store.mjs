import assert from 'node:assert/strict';
import {
    EXTERNAL_SCHEMA_VERSION,
    MOD_VOLUME_KIND,
    EXT_VOLUME_KIND,
    isReservedGeneratorName,
    isHotGenerator,
    getExternalChatPointer,
    isExternalChatMeta,
    isExternalFloorCcore,
    generateShortId,
    buildModFileName,
    buildExtFileName,
    extractOuterSwipeText,
    encodeSwipePointer,
    parseSwipePointer,
    computeTextHash,
    computeTextFp4,
    buildSwipeOrigin,
    scoreOriginMatch,
    alignSidsOnSwipeDeleted,
    shiftSidsOnDeleteOuter,
    shiftSidsOnInsertOuter,
    createEmptyManifest,
    normalizeManifest,
    createEmptyModVolume,
    createEmptyExtVolume,
    createEmptyStoresIndex,
    upsertStoresIndexFamily,
    estimateJsonBytes,
    shouldRolloverVolume,
    pickWritablePartForSid,
    mergeModVolumeWithPatch,
    mergeExtVolumeWithPatch,
    hashNodeValue,
    composeFloorGeneratorsFromSids,
    diffFloorGeneratorsAgainstCommitted,
    computeChatChainHashes,
    matchForkBranchesByChainHash,
    mergeExternalSwipeRecords,
    analyzeChatStorageComposition,
    buildExternalMigrationPlan,
    buildInlineWriteBackPlan,
    buildChatFloorSidsCatalog,
    buildVirtualMessagesFromExternalExtras,
    planOriginRelink,
    applyOriginRelinkToMessages,
    inspectOrphanRecords,
    removeFamilyFromStoresIndex,
    extractFirstJsonObjectFromArrayPrefix,
    createFirstJsonObjectStreamParser,
} from '../src/services/storage/externalChatStoreCore.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('constants, predicates, and file names', () => {
    assert.equal(isReservedGeneratorName('_origin'), true);
    assert.equal(isReservedGeneratorName('__proto__'), true);
    assert.equal(isReservedGeneratorName('constructor'), true);
    assert.equal(isReservedGeneratorName('prototype'), true);
    assert.equal(isReservedGeneratorName('modules'), false);
    assert.equal(isHotGenerator('modules'), true);
    assert.equal(isHotGenerator('images'), false);

    assert.deepEqual(
        getExternalChatPointer({ ccore: { schema: EXTERNAL_SCHEMA_VERSION, fid: 'f_abc', cid: 'c_1' } }),
        { schema: 2, fid: 'f_abc', cid: 'c_1' },
    );
    assert.equal(getExternalChatPointer({ ccore: { schema: 1, fid: 'f_abc' } }), null);
    assert.equal(isExternalChatMeta({ ccore: { schema: 2, fid: '' } }), false);
    assert.equal(isExternalFloorCcore({ sids: { '0': 's_a:1234' } }), true);
    assert.equal(isExternalFloorCcore({ sids: { '0': 's_a:1234' }, generators: {} }), false);

    assert.equal(buildModFileName('f_abc', 0), 'ccore_chat_f_abc_mod.json');
    assert.equal(buildModFileName('f_abc', 2), 'ccore_chat_f_abc_mod_p2.json');
    assert.equal(buildExtFileName('f_abc', 3), 'ccore_chat_f_abc_p3.json');
    assert.match(generateShortId('s'), /^s_[a-z0-9]+$/);
    assert.equal(extractOuterSwipeText({ swipe_id: 1, mes: 'active', swipes: ['zero', 'one'] }, 0), 'zero');
    assert.equal(extractOuterSwipeText({ swipe_id: 0, mes: 'fallback' }, 0), 'fallback');
});

test('pointer encode and parse (including legacy part@ hint)', () => {
    assert.equal(encodeSwipePointer('s_a1b2', '7F3A99'), 's_a1b2:7f3a');
    assert.equal(encodeSwipePointer('s_a1b2'), 's_a1b2');
    assert.deepEqual(parseSwipePointer('s_a1b2:7f3a'), { sid: 's_a1b2', fp4: '7f3a', partHint: null });
    assert.deepEqual(parseSwipePointer('s_a1b2'), { sid: 's_a1b2', fp4: '', partHint: null });
    assert.deepEqual(parseSwipePointer('2@s_a1b2:9c12'), { sid: 's_a1b2', fp4: '9c12', partHint: 2 });
    assert.equal(parseSwipePointer(''), null);
    assert.equal(parseSwipePointer('bad@sid:zzzz'), null);
    assert.equal(parseSwipePointer('s_a1b2:12:34'), null);
});

test('hashing, fp4, _origin, and scoreOriginMatch', () => {
    const h1 = computeTextHash('她推开木门，风铃轻响。');
    const h2 = computeTextHash('她推开木门，风铃轻响！');
    assert.match(h1, /^[0-9a-f]{8}$/);
    assert.notEqual(h1, h2);

    const fp1 = computeTextFp4('A'.repeat(500) + 'MID' + 'B'.repeat(500));
    const fp2 = computeTextFp4('A'.repeat(500) + 'MIE' + 'B'.repeat(500));
    assert.match(fp1, /^[0-9a-f]{4}$/);
    assert.notEqual(fp1, fp2);

    const origin = buildSwipeOrigin({
        chatName: '主线',
        floor: 12,
        outerSwipe: 1,
        sendDate: '2026-12-20@10:00',
        text: '  第一行\n\n第二行  '.repeat(20),
        now: 1000,
    });
    assert.equal(origin.createdAt, 1000);
    assert.equal(origin.updatedAt, 1000);
    assert.ok(origin.snippet.length <= 80);
    assert.ok(!origin.snippet.includes('\n'));

    const origin2 = buildSwipeOrigin({ text: '新正文', now: 2000, prevOrigin: origin });
    assert.equal(origin2.createdAt, 1000);
    assert.equal(origin2.updatedAt, 2000);
    assert.equal(origin2.chatName, '主线');

    const match = scoreOriginMatch(origin2, { send_date: '2026-12-20@10:00', swipes: ['other', '新正文'] }, 12, 1);
    assert.equal(match.matchedHash, true);
    assert.equal(match.matchedDate, true);
    assert.equal(match.matchedFloor, true);
    assert.ok(match.score >= 140);
});

test('alignSidsOnSwipeDeleted handles first, middle, last, duplicates, and no-op', () => {
    const sw = ['第一条不同的长正文内容A', '第二条不同的长正文内容B', '第三条不同的长正文内容C'];
    const sids = {
        '0': encodeSwipePointer('s_0', computeTextFp4(sw[0])),
        '1': encodeSwipePointer('s_1', computeTextFp4(sw[1])),
        '2': encodeSwipePointer('s_2', computeTextFp4(sw[2])),
    };

    // No-op when untouched
    const noop = alignSidsOnSwipeDeleted(sids, sw);
    assert.equal(noop.changed, false);
    assert.deepEqual(noop.orphanedSids, []);

    // Delete first
    const delFirst = alignSidsOnSwipeDeleted(sids, [sw[1], sw[2]]);
    assert.equal(delFirst.changed, true);
    assert.equal(parseSwipePointer(delFirst.nextSids['0']).sid, 's_1');
    assert.equal(parseSwipePointer(delFirst.nextSids['1']).sid, 's_2');
    assert.deepEqual(delFirst.orphanedSids, ['s_0']);

    // Delete middle
    const delMid = alignSidsOnSwipeDeleted(sids, [sw[0], sw[2]]);
    assert.equal(delMid.changed, true);
    assert.equal(parseSwipePointer(delMid.nextSids['0']).sid, 's_0');
    assert.equal(parseSwipePointer(delMid.nextSids['1']).sid, 's_2');
    assert.deepEqual(delMid.orphanedSids, ['s_1']);

    // Delete last
    const delLast = alignSidsOnSwipeDeleted(sids, [sw[0], sw[1]]);
    assert.equal(delLast.changed, true);
    assert.equal(parseSwipePointer(delLast.nextSids['0']).sid, 's_0');
    assert.equal(parseSwipePointer(delLast.nextSids['1']).sid, 's_1');
    assert.deepEqual(delLast.orphanedSids, ['s_2']);

    // Duplicate short texts preserve minimal displacement
    const dupFp = computeTextFp4('嗯。');
    const dupSids = {
        '0': encodeSwipePointer('s_d0', dupFp),
        '1': encodeSwipePointer('s_d1', dupFp),
        '2': encodeSwipePointer('s_d2', dupFp),
    };
    const delDup = alignSidsOnSwipeDeleted(dupSids, ['嗯。', '嗯。']);
    assert.equal(delDup.changed, true);
    assert.equal(parseSwipePointer(delDup.nextSids['0']).sid, 's_d0');
    assert.equal(parseSwipePointer(delDup.nextSids['1']).sid, 's_d1');
    assert.deepEqual(delDup.orphanedSids, ['s_d2']);
});

test('shiftSidsOnDeleteOuter and shiftSidsOnInsertOuter', () => {
    const sids = { '0': 's_0:aaaa', '1': 's_1:bbbb', '2': 's_2:cccc' };
    const del = shiftSidsOnDeleteOuter(sids, 1);
    assert.equal(del.changed, true);
    assert.equal(del.orphanedSid, 's_1');
    assert.deepEqual(del.nextSids, { '0': 's_0:aaaa', '1': 's_2:cccc' });

    const ins = shiftSidsOnInsertOuter(sids, 1);
    assert.equal(ins.changed, true);
    assert.deepEqual(ins.nextSids, { '0': 's_0:aaaa', '2': 's_1:bbbb', '3': 's_2:cccc' });
});

test('composeFloorGeneratorsFromSids and diffFloorGeneratorsAgainstCommitted (incl. in-place mutation)', () => {
    const sids = { '0': 's_a:1111' };
    const modRec = { _origin: { floor: 0 }, modules: { swipe_id: 0, swipes: { '0': { text: 'm0' } } } };
    const extRec = {
        _origin: { floor: 0 },
        images: { swipe_id: 0, swipes: { '0': { text: 'img0' } } },
        _evil: { '0': 'x' },
        constructor: { '0': 'y' },
    };

    const composed = composeFloorGeneratorsFromSids(
        sids,
        (sid) => (sid === 's_a' ? modRec : null),
        (sid) => (sid === 's_a' ? extRec : null),
    );
    assert.ok(composed.modules['0']);
    assert.ok(composed.images['0']);
    assert.equal(composed.constructor, Object); // prototype, not own property
    assert.equal(Object.prototype.hasOwnProperty.call(composed, 'constructor'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(composed, '_origin'), false);

    const committed = new Map([
        ['s_a\0modules', hashNodeValue(modRec.modules)],
        ['s_a\0images', hashNodeValue(extRec.images)],
    ]);
    const lookup = (_o, sid, g) => committed.get(`${sid}\0${g}`) || '';
    const existingKeys = () => ['modules', 'images'];

    // Editing images only -> extPatches only
    const imgOnlyBag = {
        modules: composed.modules,
        images: { '0': { swipe_id: 0, swipes: { '0': { text: 'img_updated' } } } },
    };
    const d1 = diffFloorGeneratorsAgainstCommitted(imgOnlyBag, sids, lookup, existingKeys);
    assert.equal(d1.modPatches.size, 0);
    assert.equal(d1.extPatches.size, 1);
    assert.equal(d1.extPatches.get('0').get('images').swipes['0'].text, 'img_updated');

    // Editing modules only -> modPatches only
    const modOnlyBag = {
        modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'mod_updated' } } } },
        images: composed.images,
    };
    const d2 = diffFloorGeneratorsAgainstCommitted(modOnlyBag, sids, lookup, existingKeys);
    assert.equal(d2.modPatches.size, 1);
    assert.equal(d2.extPatches.size, 0);

    // IN-PLACE MUTATION detection via committed hash!
    composed.images['0'].swipes['0'].text = 'mutated_in_place';
    const d3 = diffFloorGeneratorsAgainstCommitted(composed, sids, lookup, existingKeys);
    assert.equal(d3.modPatches.size, 0);
    assert.equal(d3.extPatches.size, 1);
    assert.equal(d3.extPatches.get('0').get('images').swipes['0'].text, 'mutated_in_place');
});

test('multi-tab dirty-sid merge write preserves untouched remote data and unions manifest', () => {
    const baseMod = createEmptyModVolume('f_1', 0, 100);
    const tabA = mergeModVolumeWithPatch(baseMod, {
        fid: 'f_1',
        part: 0,
        dirtySwipes: { s_a: { _origin: { floor: 0 }, modules: { swipe_id: 0, swipes: { '0': { text: 'A' } } } } },
        dirtyChats: { c_a: { ownerChatKey: 'char::A', wbBindings: { b1: { '1': 'on' } } } },
        manifestPatch: { extParts: [0], sidExtPart: { s_a: 0 } },
        now: 200,
    });
    const tabB = mergeModVolumeWithPatch(tabA, {
        fid: 'f_1',
        part: 0,
        dirtySwipes: { s_b: { _origin: { floor: 1 }, modules: { swipe_id: 0, swipes: { '0': { text: 'B' } } } } },
        dirtyChats: { c_b: { ownerChatKey: 'char::B', charMacros: { k: 'v' } } },
        manifestPatch: { extParts: [1], sidExtPart: { s_b: 1 } },
        now: 300,
    });
    assert.ok(tabB.swipes.s_a && tabB.swipes.s_b);
    assert.ok(tabB.chats.c_a && tabB.chats.c_b);
    assert.deepEqual(tabB.manifest.extParts, [0, 1]);
    assert.deepEqual(tabB.manifest.sidExtPart, { s_a: 0, s_b: 1 });

    const baseExt = createEmptyExtVolume('f_1', 0, 100);
    const extA = mergeExtVolumeWithPatch(baseExt, {
        fid: 'f_1',
        part: 0,
        dirtySwipes: { s_a: { _origin: { floor: 0 }, images: { swipe_id: 0, swipes: {} } } },
        now: 200,
    });
    const extB = mergeExtVolumeWithPatch(extA, {
        fid: 'f_1',
        part: 0,
        dirtySwipes: { s_a: { voices: { swipe_id: 0, swipes: {} } }, s_b: { extra: { swipe_id: 0, swipes: {} } } },
        now: 300,
    });
    assert.ok(extB.swipes.s_a.images);
    assert.ok(extB.swipes.s_a.voices);
    assert.ok(extB.swipes.s_b.extra);
});

test('volume rollover and pickWritablePartForSid', () => {
    const manifest = normalizeManifest({ modParts: [0], extParts: [0], sidExtPart: { s_old: 0 }, sidModPart: {} });
    const bytesMap = new Map([[0, 8 * 1024 * 1024]]);
    // Existing sid stays in part 0
    assert.equal(pickWritablePartForSid(manifest, EXT_VOLUME_KIND, 's_old', bytesMap, 7 * 1024 * 1024), 0);
    // New sid rolls to part 1
    assert.equal(pickWritablePartForSid(manifest, EXT_VOLUME_KIND, 's_new', bytesMap, 7 * 1024 * 1024), 1);
    assert.equal(pickWritablePartForSid(manifest, MOD_VOLUME_KIND, 's_new', bytesMap, 7 * 1024 * 1024), 1);

    const bigVol = { a: 'x'.repeat(200) };
    assert.ok(estimateJsonBytes(bigVol) > 200);
    assert.equal(shouldRolloverVolume(bigVol, 100), true);
    assert.equal(shouldRolloverVolume(bigVol, 1000), false);
    assert.deepEqual(createEmptyManifest().modParts, [0]);
});

test('chainHash fork matching (short duplicates + layer-2 edit candidates)', () => {
    const base = [
        { is_user: true, swipe_id: 0, mes: '嗯。', swipes: ['嗯。'] },
        { is_user: false, swipe_id: 0, mes: '开场白：她看着窗外的雨滴落下来，沉默了很久。', swipes: ['开场白：她看着窗外的雨滴落下来，沉默了很久。'] },
        { is_user: true, swipe_id: 0, mes: '嗯。', swipes: ['嗯。'] },
        { is_user: false, swipe_id: 0, mes: '分叉前的共同长回复内容，超过二十个字符用来测试第二层匹配。', swipes: ['分叉前的共同长回复内容，超过二十个字符用来测试第二层匹配。'] },
        { is_user: false, swipe_id: 0, mes: '主线独有结尾。', swipes: ['主线独有结尾。'] },
    ];
    const branch = [
        { is_user: true, swipe_id: 0, mes: '嗯。', swipes: ['嗯。'] },
        { is_user: false, swipe_id: 0, mes: '开场白：她看着窗外的雨滴落下来，沉默了很久！', swipes: ['开场白：她看着窗外的雨滴落下来，沉默了很久！'] },
        { is_user: true, swipe_id: 0, mes: '嗯。', swipes: ['嗯。'] },
        { is_user: false, swipe_id: 0, mes: '分叉前的共同长回复内容，超过二十个字符用来测试第二层匹配。', swipes: ['分叉前的共同长回复内容，超过二十个字符用来测试第二层匹配。'] },
        { is_user: false, swipe_id: 0, mes: '分支独有结尾。', swipes: ['分支独有结尾。'] },
    ];

    const res = matchForkBranchesByChainHash(base, branch, { minEditTextLen: 20 });
    // Floor 0 exact match
    assert.ok(res.exactMatches.some(m => m.floor === 0));
    // Floor 2 "嗯。" does NOT exact match because floor 1 diverged, and < 20 chars so NOT in editCandidates
    assert.ok(!res.exactMatches.some(m => m.floor === 2));
    assert.ok(!res.editCandidates.some(m => m.floor === 2));
    // Floor 3 exact text >= 20 chars caught as layer-2 edit candidate
    assert.ok(res.editCandidates.some(m => m.floor === 3));
    assert.ok(res.branchOnly.some(m => m.floor === 4));

    const chains = computeChatChainHashes(base);
    assert.notEqual(chains[0].activeChainHash, chains[2].activeChainHash);
});

test('mergeExternalSwipeRecords deduplicates identical versions and keeps unique ones', () => {
    const recA = {
        _origin: { floor: 5, createdAt: 100, updatedAt: 200 },
        images: { swipe_id: 0, swipes: { '0': { text: 'v0', createdAt: 100 }, '1': { text: 'onlyA', createdAt: 150 } } },
    };
    const recB = {
        _origin: { floor: 5, createdAt: 120, updatedAt: 300 },
        images: { swipe_id: 0, swipes: { '0': { text: 'v0', createdAt: 999 }, '1': { text: 'onlyB', createdAt: 250 } } },
        voices: { swipe_id: 0, swipes: { '0': { text: 'vb' } } },
    };
    const merged = mergeExternalSwipeRecords(recA, recB);
    assert.equal(merged._origin.createdAt, 100);
    assert.equal(merged._origin.updatedAt, 300);
    assert.equal(Object.keys(merged.images.swipes).length, 3);
    assert.deepEqual(
        Object.values(merged.images.swipes).map(v => v.text),
        ['v0', 'onlyA', 'onlyB'],
    );
    assert.ok(merged.voices.swipes['0']);
});

test('upsertStoresIndexFamily updates families, byChatKey, and byChatHash', () => {
    const idx0 = createEmptyStoresIndex();
    const idx1 = upsertStoresIndexFamily(idx0, {
        fid: 'f_1',
        charName: '角色A',
        chatName: '主线',
        chatHash: 'main_123',
        modParts: [0],
        extParts: [0, 1],
        updatedAt: 500,
    });
    const idx2 = upsertStoresIndexFamily(idx1, {
        fid: 'f_1',
        charName: '角色A',
        chatName: '分支B',
        chatHash: 'fork_456',
        modParts: [0],
        extParts: [2],
        updatedAt: 600,
    });
    assert.deepEqual(idx2.families.f_1.chats, ['主线', '分支B']);
    assert.deepEqual(idx2.families.f_1.extParts, [0, 1, 2]);
    assert.equal(idx2.byChatKey['角色A::主线'], 'f_1');
    assert.equal(idx2.byChatKey['角色A::分支B'], 'f_1');
    assert.equal(idx2.byChatHash.main_123, 'f_1');
    assert.equal(idx2.byChatHash.fork_456, 'f_1');
});

test('S2 analyzeChatStorageComposition breaks down inline vs external chats', () => {
    const msgs = [
        {
            is_user: false,
            swipe_id: 0,
            mes: '正文内容示例',
            swipes: ['正文内容示例'],
            ccore: {
                generators: {
                    modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'MOD_DATA'.repeat(10) } } } },
                    images: { '0': { swipe_id: 0, swipes: { '0': { text: 'IMG_DATA'.repeat(10) } } } },
                    voices: { '0': { swipe_id: 0, swipes: { '0': { text: 'VO_DATA'.repeat(5) } } } },
                    theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'EX_DATA'.repeat(5) } } } },
                },
            },
        },
    ];
    const stats = analyzeChatStorageComposition(msgs, { ccore: { wbBindings: { b1: { '1': 'on' } } } });
    assert.equal(stats.isExternal, false);
    assert.equal(stats.inlineCcoreFloors, 1);
    assert.equal(stats.totalInlineSids, 1);
    assert.ok(stats.modulesBytes > 0 && stats.imagesBytes > 0 && stats.voicesBytes > 0 && stats.extrasBytes > 0);
    assert.ok(stats.estimatedAfterBytes < stats.totalBytes);
});

test('S2 buildExternalMigrationPlan single chat split + rollover + round-trip inline write-back', () => {
    const baseChat = {
        charName: '角色A',
        chatName: '主线',
        meta: {
            chat_metadata: {
                chat_id_hash: 'h_main',
                note: 'keep-me',
                ccore: {
                    chatModuleEntries: [{ id: 'e1', name: '状态' }],
                    charMacros: { mood: 'happy' },
                    wbBindings: { book1: { '2': 'on' } },
                },
            },
        },
        messages: [
            {
                is_user: false,
                swipe_id: 0,
                mes: '第一楼',
                swipes: ['第一楼'],
                extra: { foo: 1, ccore: { generators: { modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'LEGACY_MOD'.repeat(15) } } } } } } },
            },
            {
                is_user: false,
                swipe_id: 0,
                mes: '第二楼',
                swipes: ['第二楼'],
                ccore: {
                    generators: {
                        modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'M2'.repeat(40) } } } },
                        images: { '0': { swipe_id: 0, swipes: { '0': { text: 'I2'.repeat(40) } } } },
                        voices: { '0': { swipe_id: 0, swipes: { '0': { text: 'V2'.repeat(20) } } } },
                        theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'T2'.repeat(20) } } } },
                    },
                },
            },
        ],
    };

    const plan = buildExternalMigrationPlan({
        fid: 'f_test',
        baseChat,
        softLimitBytes: 380,
        now: 1000,
    });
    assert.equal(plan.fid, 'f_test');
    assert.ok(plan.modVolumes.length >= 2, 'should roll over mod volume under small limit');
    assert.ok(plan.extVolumes.length >= 1);
    const mc = plan.migratedChats[0];
    assert.equal(mc.strippedMeta.chat_metadata.note, 'keep-me');
    assert.deepEqual(mc.strippedMeta.chat_metadata.ccore, { schema: 2, fid: 'f_test', cid: mc.cid });
    assert.equal(mc.strippedMessages[0].extra.foo, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(mc.strippedMessages[0].extra, 'ccore'), false);
    assert.ok(mc.strippedMessages[1].ccore.sids['0']);
    assert.equal(mc.strippedMessages[1].ccore.generators, undefined);

    const mod0 = plan.modVolumes[0].doc;
    assert.deepEqual(mod0.chats[mc.cid].chatModuleEntries, [{ id: 'e1', name: '状态' }]);
    assert.deepEqual(mod0.chats[mc.cid].wbBindings, { book1: { '2': 'on' } });
    assert.deepEqual(mod0.chats[mc.cid].charMacros, { mood: 'happy' });

    // Round-trip inline write-back
    const family = {
        chats: new Map(Object.entries(mod0.chats)),
        swipesMod: new Map(),
        swipesExt: new Map(),
    };
    for (const mv of plan.modVolumes) {
        for (const [sid, rec] of Object.entries(mv.doc.swipes)) family.swipesMod.set(sid, rec);
    }
    for (const ev of plan.extVolumes) {
        for (const [sid, rec] of Object.entries(ev.doc.swipes)) family.swipesExt.set(sid, rec);
    }

    const wb = buildInlineWriteBackPlan({
        meta: mc.strippedMeta,
        messages: mc.strippedMessages,
        family,
    });
    assert.equal(wb.changed, true);
    assert.deepEqual(wb.inlineMeta.chat_metadata.ccore, baseChat.meta.chat_metadata.ccore);
    assert.deepEqual(wb.inlineMessages[1].ccore.generators, baseChat.messages[1].ccore.generators);
    assert.equal(wb.inlineMessages[1].ccore.sids, undefined);
    assert.equal(wb.inlineMessages[0].ccore.generators.modules['0'].swipes['0'].text, 'LEGACY_MOD'.repeat(15));
});

test('S2 buildExternalMigrationPlan multi-branch chainHash merge + edit confirmation + conflict dedup', () => {
    const commonLong = '这是一段超过二十个字的公共剧情正文，用于测试第二层改字兜底匹配。';
    const baseChat = {
        charName: '角色A',
        chatName: '主线',
        meta: { chat_metadata: { ccore: { wbBindings: { b1: { '1': 'on' } } } } },
        messages: [
            { is_user: false, swipe_id: 0, mes: '公共开场白', swipes: ['公共开场白'], ccore: { generators: { images: { '0': { swipe_id: 0, swipes: { '0': { text: 'shared-v0' }, '1': { text: 'base-only' } } } } } } },
            { is_user: true, swipe_id: 0, mes: '原文错别字', swipes: ['原文错别字'] },
            { is_user: false, swipe_id: 0, mes: commonLong, swipes: [commonLong], ccore: { generators: { theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'base-th' } } } } } } },
            { is_user: false, swipe_id: 0, mes: '主线结局', swipes: ['主线结局'], ccore: { generators: { theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'end-base' } } } } } } },
        ],
    };
    const branchChat = {
        charName: '角色A',
        chatName: '分支B',
        meta: { chat_metadata: { ccore: { wbBindings: { b1: { '1': 'off' } } } } },
        messages: [
            { is_user: false, swipe_id: 0, mes: '公共开场白', swipes: ['公共开场白'], ccore: { generators: { images: { '0': { swipe_id: 0, swipes: { '0': { text: 'shared-v0' }, '1': { text: 'branch-only' } } } } } } },
            { is_user: true, swipe_id: 0, mes: '改过的错字', swipes: ['改过的错字'] },
            { is_user: false, swipe_id: 0, mes: commonLong, swipes: [commonLong], ccore: { generators: { theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'branch-th' } } } } } } },
            { is_user: false, swipe_id: 0, mes: '分支结局', swipes: ['分支结局'], ccore: { generators: { theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'end-branch' } } } } } } },
        ],
    };

    // Confirmed edit candidate on branch 0 floor 2 outer 0
    const planConfirmed = buildExternalMigrationPlan({
        fid: 'f_fork',
        baseChat,
        branchChats: [branchChat],
        confirmedEditKeys: new Set(['0:2:0']),
        now: 1000,
    });
    const [mBase, mBranch] = planConfirmed.migratedChats;
    assert.notEqual(mBase.cid, mBranch.cid);
    assert.deepEqual(planConfirmed.modVolumes[0].doc.chats[mBase.cid].wbBindings, { b1: { '1': 'on' } });
    assert.deepEqual(planConfirmed.modVolumes[0].doc.chats[mBranch.cid].wbBindings, { b1: { '1': 'off' } });

    // Floor 0 shared via chainHash & dedup merged (shared-v0 + base-only + branch-only = 3 versions)
    const sid0Base = parseSwipePointer(mBase.strippedMessages[0].ccore.sids['0']).sid;
    const sid0Br = parseSwipePointer(mBranch.strippedMessages[0].ccore.sids['0']).sid;
    assert.equal(sid0Base, sid0Br);
    assert.equal(Object.keys(planConfirmed.extVolumes[0].doc.swipes[sid0Base].images.swipes).length, 3);

    // Floor 2 shared because confirmedEditKeys includes '0:2:0'
    assert.equal(
        parseSwipePointer(mBase.strippedMessages[2].ccore.sids['0']).sid,
        parseSwipePointer(mBranch.strippedMessages[2].ccore.sids['0']).sid,
    );
    // Floor 3 isolated
    assert.notEqual(
        parseSwipePointer(mBase.strippedMessages[3].ccore.sids['0']).sid,
        parseSwipePointer(mBranch.strippedMessages[3].ccore.sids['0']).sid,
    );

    // Without confirmation, floor 2 stays isolated
    const planUnconfirmed = buildExternalMigrationPlan({
        fid: 'f_fork2',
        baseChat,
        branchChats: [branchChat],
        confirmedEditKeys: new Set(),
        now: 1000,
    });
    assert.notEqual(
        parseSwipePointer(planUnconfirmed.migratedChats[0].strippedMessages[2].ccore.sids['0']).sid,
        parseSwipePointer(planUnconfirmed.migratedChats[1].strippedMessages[2].ccore.sids['0']).sid,
    );
});

test('S2 externalize base first, then merge fork branch later without wiping metadata or versions', () => {
    const baseChat = {
        charName: '角色A',
        chatName: '主线',
        meta: {
            chat_metadata: {
                ccore: {
                    wbBindings: { b1: { '1': 'on' } },
                    chatModuleEntries: [{ id: 'm1', name: '状态栏' }],
                },
            },
        },
        messages: [
            {
                is_user: false,
                swipe_id: 0,
                mes: '公共开场',
                swipes: ['公共开场'],
                ccore: {
                    generators: {
                        images: { '0': { swipe_id: 0, swipes: { '0': { text: 'v0' }, '1': { text: 'base-v1' } } } },
                    },
                },
            },
            { is_user: false, swipe_id: 0, mes: '主线后续', swipes: ['主线后续'] },
        ],
    };

    const plan1 = buildExternalMigrationPlan({ fid: 'f_remerge', baseChat, now: 100 });
    const mBase1 = plan1.migratedChats[0];
    const existingFamily = {
        manifest: plan1.manifest,
        chats: new Map(Object.entries(plan1.modVolumes[0].doc.chats)),
        swipesMod: new Map(Object.entries(plan1.modVolumes[0].doc.swipes)),
        swipesExt: new Map(Object.entries(plan1.extVolumes[0].doc.swipes)),
        partBytesMod: new Map([[0, 1000]]),
        partBytesExt: new Map([[0, 1000]]),
    };

    const branchChat = {
        charName: '角色A',
        chatName: '分支 later',
        meta: { chat_metadata: { ccore: { wbBindings: { b1: { '2': 'off' } } } } },
        messages: [
            {
                is_user: false,
                swipe_id: 0,
                mes: '公共开场',
                swipes: ['公共开场'],
                ccore: {
                    generators: {
                        images: { '0': { swipe_id: 0, swipes: { '0': { text: 'v0' }, '1': { text: 'branch-v2' } } } },
                    },
                },
            },
            { is_user: false, swipe_id: 0, mes: '分支后续', swipes: ['分支后续'] },
        ],
    };

    const plan2 = buildExternalMigrationPlan({
        fid: 'f_remerge',
        baseChat: {
            charName: '角色A',
            chatName: '主线',
            meta: mBase1.strippedMeta,
            messages: mBase1.strippedMessages,
        },
        branchChats: [branchChat],
        existingFamily,
        now: 200,
    });

    assert.equal(plan2.fid, 'f_remerge');
    const [mBase2, mBranch2] = plan2.migratedChats;
    assert.equal(mBase2.cid, mBase1.cid);
    assert.notEqual(mBranch2.cid, mBase1.cid);
    assert.deepEqual(plan2.modVolumes[0].doc.chats[mBase1.cid].wbBindings, { b1: { '1': 'on' } });
    assert.deepEqual(plan2.modVolumes[0].doc.chats[mBase1.cid].chatModuleEntries, [{ id: 'm1', name: '状态栏' }]);
    assert.deepEqual(plan2.modVolumes[0].doc.chats[mBranch2.cid].wbBindings, { b1: { '2': 'off' } });

    const sid0Base = parseSwipePointer(mBase2.strippedMessages[0].ccore.sids['0']).sid;
    const sid0Branch = parseSwipePointer(mBranch2.strippedMessages[0].ccore.sids['0']).sid;
    assert.equal(sid0Base, sid0Branch);
    assert.deepEqual(
        Object.values(plan2.extVolumes[0].doc.swipes[sid0Base].images.swipes).map(v => v.text),
        ['v0', 'base-v1', 'branch-v2'],
    );
});

test('S3 buildChatFloorSidsCatalog and buildVirtualMessagesFromExternalExtras (Case A/B/C)', () => {
    const baseChat = {
        charName: '角色A',
        chatName: '主线',
        meta: { chat_metadata: {} },
        messages: [
            { is_user: true, swipe_id: 0, mes: '你好', swipes: ['你好'] },
            {
                is_user: false,
                swipe_id: 1,
                mes: '回二',
                swipes: ['回一', '回二'],
                ccore: {
                    generators: {
                        modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'MOD' } } } },
                        images: { '0': { swipe_id: 0, swipes: { '0': { text: 'IMG' } } } },
                        theater: { '1': { swipe_id: 0, swipes: { '0': { text: '番外内容' } } } },
                    },
                },
            },
        ],
    };
    const plan = buildExternalMigrationPlan({ fid: 'f_fast', baseChat, now: 100 });
    const cid = plan.migratedChats[0].cid;
    const mod0 = plan.modVolumes[0].doc;
    assert.ok(mod0.chats[cid].floorSids['1']);

    const family = {
        chats: new Map(Object.entries(mod0.chats)),
        swipesMod: new Map(Object.entries(mod0.swipes)),
        swipesExt: new Map(Object.entries(plan.extVolumes[0].doc.swipes)),
    };

    // Case A: authoritative floorSids catalog
    const vA = buildVirtualMessagesFromExternalExtras({ family, cid, totalFamilyChats: 2 });
    assert.equal(vA.usedCatalog, true);
    assert.equal(vA.messages[1].swipe_id, 1);
    assert.equal(vA.messages[1].ccore.generators.theater['1'].swipes['0'].text, '番外内容');
    assert.equal(vA.messages[1].ccore.generators.modules, undefined);
    assert.equal(vA.messages[1].ccore.generators.images, undefined);

    // Case B: single-chat family fallback without floorSids
    const familyNoCatalog = {
        chats: new Map([[cid, { ownerChatKey: '角色A::主线' }]]),
        swipesMod: family.swipesMod,
        swipesExt: family.swipesExt,
    };
    const vB = buildVirtualMessagesFromExternalExtras({ family: familyNoCatalog, cid, chatName: '主线', totalFamilyChats: 1 });
    assert.equal(vB.usedCatalog, false);
    assert.equal(vB.messages[1].ccore.generators.theater['1'].swipes['0'].text, '番外内容');

    // Case C: multi-chat family without floorSids returns null
    const vC = buildVirtualMessagesFromExternalExtras({ family: familyNoCatalog, cid, totalFamilyChats: 2 });
    assert.equal(vC, null);
    assert.ok(buildChatFloorSidsCatalog(plan.migratedChats[0].strippedMessages)['1']);
});

test('S3 planOriginRelink and applyOriginRelinkToMessages recover lost pointers', () => {
    const baseChat = {
        charName: '角色A',
        chatName: '主线',
        meta: { chat_metadata: {} },
        messages: [
            {
                is_user: false,
                swipe_id: 0,
                send_date: '2026-12-20@10:00',
                mes: '第一楼独特的故事正文内容。',
                swipes: ['第一楼独特的故事正文内容。'],
                ccore: { generators: { modules: { '0': { swipe_id: 0, swipes: { '0': { text: 'M0' } } } } } },
            },
            {
                is_user: false,
                swipe_id: 0,
                send_date: '2026-12-20@10:05',
                mes: '第二楼另一段独特剧情。',
                swipes: ['第二楼另一段独特剧情。'],
                ccore: { generators: { theater: { '0': { swipe_id: 0, swipes: { '0': { text: 'T1' } } } } } },
            },
        ],
    };
    const plan = buildExternalMigrationPlan({ fid: 'f_relink', baseChat, now: 100 });
    const family = {
        chats: new Map(Object.entries(plan.modVolumes[0].doc.chats)),
        swipesMod: new Map(Object.entries(plan.modVolumes[0].doc.swipes)),
        swipesExt: new Map(Object.entries(plan.extVolumes[0].doc.swipes)),
    };

    // Simulate disaster: wipe ALL ccore pointers
    const wipedMessages = baseChat.messages.map(({ ccore: _drop, ...rest }) => ({ ...rest }));
    const relinkPlan = planOriginRelink(wipedMessages, family);
    assert.equal(relinkPlan.candidates.length, 2);
    assert.equal(relinkPlan.unmatchedSids.length, 0);
    assert.ok(relinkPlan.candidates.every(c => c.matchedHash && c.score >= 100));

    const applied = applyOriginRelinkToMessages(wipedMessages, {}, {
        fid: 'f_relink',
        cid: plan.migratedChats[0].cid,
        acceptedCandidates: relinkPlan.candidates,
    });
    assert.equal(applied.linkedCount, 2);
    assert.equal(applied.relinkedMeta.ccore.fid, 'f_relink');
    assert.equal(
        parseSwipePointer(applied.relinkedMessages[1].ccore.sids['0']).sid,
        parseSwipePointer(plan.migratedChats[0].strippedMessages[1].ccore.sids['0']).sid,
    );
});

test('S3 inspectOrphanRecords and removeFamilyFromStoresIndex', () => {
    const family = {
        swipesMod: new Map([
            ['s_keep', { _origin: { floor: 0, updatedAt: 100 }, modules: { swipe_id: 0, swipes: {} } }],
            ['s_orph', { _origin: { floor: 1, updatedAt: 200, snippet: '旧记录' }, modules: { swipe_id: 0, swipes: {} } }],
        ]),
        swipesExt: new Map([
            ['s_orph', { _origin: { floor: 1, updatedAt: 200 }, theater: { swipe_id: 0, swipes: {} } }],
        ]),
    };
    const info = inspectOrphanRecords({ family, referencedSids: new Set(['s_keep']) });
    assert.equal(info.totalSids, 2);
    assert.equal(info.orphans.length, 1);
    assert.equal(info.orphans[0].sid, 's_orph');
    assert.equal(info.orphans[0].hasMod, true);
    assert.equal(info.orphans[0].hasExt, true);
    assert.ok(info.totalOrphanBytes > 0);

    const idx = {
        version: 1,
        updatedAt: 1,
        families: { f_del: { charName: 'A', chats: ['c1'] }, f_keep: { charName: 'B', chats: ['c2'] } },
        byChatHash: { h1: 'f_del', h2: 'f_keep' },
        byChatKey: { 'A::c1': 'f_del', 'B::c2': 'f_keep' },
    };
    const nextIdx = removeFamilyFromStoresIndex(idx, 'f_del');
    assert.equal(nextIdx.families.f_del, undefined);
    assert.ok(nextIdx.families.f_keep);
    assert.equal(nextIdx.byChatHash.h1, undefined);
    assert.equal(nextIdx.byChatHash.h2, 'f_keep');
    assert.equal(nextIdx.byChatKey['A::c1'], undefined);
    assert.equal(nextIdx.byChatKey['B::c2'], 'f_keep');
});

test('S3 extractFirstJsonObjectFromArrayPrefix parses element 0 from streaming prefixes', () => {
    // 1. Normal array prefix followed by truncated second message
    const normal = '[{"user_name":"U","chat_metadata":{"ccore":{"schema":2,"fid":"f1","cid":"c1"}}},{"mes":"trunc';
    const r1 = extractFirstJsonObjectFromArrayPrefix(normal);
    assert.equal(r1.done, true);
    assert.equal(Boolean(r1.invalid), false);
    assert.equal(r1.obj.chat_metadata.ccore.fid, 'f1');
    assert.equal(r1.obj.chat_metadata.ccore.cid, 'c1');

    // 2. Escaped quotes and braces inside string values
    const escaped = '  [ { "note": "a \\"quoted\\" {brace} } end", "chat_metadata": { "ccore": { "fid": "f2" } } }, {"x":1';
    const r2 = extractFirstJsonObjectFromArrayPrefix(escaped);
    assert.equal(r2.done, true);
    assert.equal(Boolean(r2.invalid), false);
    assert.equal(r2.obj.note, 'a "quoted" {brace} } end');
    assert.equal(r2.obj.chat_metadata.ccore.fid, 'f2');

    // 3. Incomplete element 0 chunk
    const incomplete = '[{"user_name":"U","chat_metadata":{"ccore":{"fi';
    const r3 = extractFirstJsonObjectFromArrayPrefix(incomplete);
    assert.equal(r3.done, false);
    assert.equal(r3.obj, null);

    // 4. Empty array
    const r4 = extractFirstJsonObjectFromArrayPrefix('  []');
    assert.equal(r4.done, true);
    assert.equal(r4.obj, null);
    assert.equal(Boolean(r4.invalid), false);

    // 5. Non-array JSON
    const r5 = extractFirstJsonObjectFromArrayPrefix('{"error":true}');
    assert.equal(r5.done, true);
    assert.equal(r5.obj, null);
    assert.equal(r5.invalid, true);
});

test('S3 createFirstJsonObjectStreamParser handles multi-chunk boundaries and split escapes', () => {
    const parser = createFirstJsonObjectStreamParser();
    const header = '{"note":"hi \\"world\\" {a}}b","nested":{"x":1},"chat_metadata":{"ccore":{"schema":2,"fid":"f_stream","cid":"c_1"}}}';
    const full = `  [ ${header} , {"mes":"should not be needed"} ]`;

    // Feed 1–3 chars at a time to force split `\"` escapes and nested braces across chunks
    const stepSizes = [1, 2, 3, 1, 2, 1, 3, 2];
    let pos = 0;
    let step = 0;
    let last = { done: false, obj: null };
    while (pos < full.length && !last.done) {
        const size = stepSizes[step % stepSizes.length];
        step += 1;
        last = parser.push(full.slice(pos, pos + size));
        pos += size;
    }

    assert.equal(last.done, true);
    assert.equal(Boolean(last.invalid), false);
    assert.equal(last.obj.note, 'hi "world" {a}}b');
    assert.equal(last.obj.nested.x, 1);
    assert.equal(last.obj.chat_metadata.ccore.fid, 'f_stream');
    // Must stop right after element 0 closes, before trailing array content finishes
    assert.ok(pos < full.length - 5, `expected early stop, stopped at ${pos}/${full.length}`);
});

console.log(`\nALL ${passed} TESTS PASSED`);
