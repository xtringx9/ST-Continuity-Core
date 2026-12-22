// scripts/verify_phase2_data_arch.mjs
// Phase 2 数据架构收口纯单测（零 ST 依赖）：
//   1. resolveImageEffectivePresetIdCore 单点解析优先级（asset / slot / __none__）
//   2. imageIndexCore assetMeta 写入、优先级读取、归一化往返、清理与 batchSetImageIndexPreset 联动
//   3. coreCharacterModel 规范化、主/NPC、绑定覆盖（含显式空数组 []）与查找
//   4. migrateLegacyStoresToCoreCharacters 无损保留 char_xxxx ID 与声线 NPC 迁移 + 回填清单
//   5. buildCharLibDirectory 过滤无外貌 NPC 与 imageEnabled:false 角色
//   6. resolveVoicesFromActiveCharacters 与核心角色库无缝对接

import assert from 'node:assert/strict';

import {
    createEmptyImageIndex,
    normalizeImageIndex,
    upsertImageIndexRecord,
    removeImageIndexByPaths,
    setImageAssetMeta,
    getImageAssetPresetId,
    batchSetImageIndexPreset,
    upsertArchivedImageRecord,
} from '../src/services/image/imageIndexCore.js';
import {
    resolveImageEffectivePresetIdCore,
} from '../src/services/image/presetResolverCore.js';
import {
    createEmptyCoreCharacterStore,
    normalizeCoreCharacterStore,
    getActiveCoreCharactersFromStore,
    findCoreCharacterInStore,
    migrateLegacyStoresToCoreCharacters,
} from '../src/services/character/coreCharacterModel.js';
import {
    buildCharLibDirectory,
} from '../src/services/image/characterResolverCore.js';
import {
    resolveVoicesFromActiveCharacters,
} from '../src/services/voice/voiceProfileModel.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

test('resolveImageEffectivePresetIdCore respects asset priority and __none__', () => {
    const baseImg = { path: 'ccore_images/a.png', presetId: 'img_preset' };
    const slot = { prompt: { presetId: 'slot_preset' } };
    const map = { 'ccore_images/a.png': 'map_preset' };

    // indexedPresetId wins over map / image / slot / default
    assert.equal(
        resolveImageEffectivePresetIdCore({
            image: baseImg,
            slot,
            assetPresetMap: map,
            indexedPresetId: 'idx_preset',
            defaultPresetId: 'def_preset',
            fallbackToDefault: true,
        }),
        'idx_preset',
    );
    // assetPresetMap wins over image / slot
    assert.equal(
        resolveImageEffectivePresetIdCore({
            image: baseImg,
            slot,
            assetPresetMap: map,
            indexedPresetId: '',
        }),
        'map_preset',
    );
    // image.presetId wins over slot
    assert.equal(
        resolveImageEffectivePresetIdCore({ image: baseImg, slot }),
        'img_preset',
    );
    // __none__ preserved explicitly
    assert.equal(
        resolveImageEffectivePresetIdCore({
            image: { path: 'ccore_images/a.png' },
            slot,
            indexedPresetId: '__none__',
            defaultPresetId: 'def_preset',
            fallbackToDefault: true,
        }),
        '__none__',
    );
    // slot mode prioritizes slot.prompt.presetId over indexedPresetId
    assert.equal(
        resolveImageEffectivePresetIdCore({
            image: baseImg,
            slot,
            indexedPresetId: 'idx_preset',
            mode: 'slot',
        }),
        'slot_preset',
    );
    assert.equal(
        resolveImageEffectivePresetIdCore({
            image: baseImg,
            slot: { prompt: { presetId: '' } },
            indexedPresetId: 'idx_preset',
            defaultPresetId: 'def_preset',
            mode: 'slot',
            fallbackToDefault: true,
        }),
        'def_preset',
    );
});

test('imageIndexCore assetMeta priority, roundtrip, batch update, and cleanup', () => {
    const idx = createEmptyImageIndex();
    upsertImageIndexRecord(idx, {
        path: 'ccore_images/chat_1.png',
        charName: 'CardA',
        chatName: 'Chat1',
        mesId: 1,
        slotId: 's1',
        presetId: 'item_preset',
    });
    upsertArchivedImageRecord(idx, {
        path: 'ccore_images/arch_1.png',
        yushe: 'arch_preset',
    });

    assert.equal(getImageAssetPresetId(idx, 'ccore_images/chat_1.png'), 'item_preset');
    assert.equal(getImageAssetPresetId(idx, 'ccore_images/arch_1.png'), 'arch_preset');

    assert.equal(setImageAssetMeta(idx, '/ccore_images/chat_1.png', { presetId: 'meta_override', seed: 42 }), true);
    assert.equal(setImageAssetMeta(idx, 'ccore_images/avatar_1.png', { presetId: 'avatar_preset' }), true);
    assert.equal(getImageAssetPresetId(idx, 'ccore_images/chat_1.png'), 'meta_override');
    assert.equal(getImageAssetPresetId(idx, 'ccore_images/avatar_1.png'), 'avatar_preset');

    const roundtrip = normalizeImageIndex(JSON.parse(JSON.stringify(idx)));
    assert.equal(roundtrip.assetMeta['ccore_images/chat_1.png'].seed, 42);
    assert.equal(roundtrip.assetMeta['ccore_images/avatar_1.png'].presetId, 'avatar_preset');

    const batchRes = batchSetImageIndexPreset(
        roundtrip,
        ['ccore_images/avatar_1.png', 'ccore_images/new_asset.png'],
        'batch_preset',
        { overwrite: true, upsertAssetMeta: true },
    );
    assert.equal(batchRes.matched, 2);
    assert.equal(batchRes.updated, 2);
    assert.equal(getImageAssetPresetId(roundtrip, 'ccore_images/avatar_1.png'), 'batch_preset');
    assert.equal(getImageAssetPresetId(roundtrip, 'ccore_images/new_asset.png'), 'batch_preset');

    removeImageIndexByPaths(roundtrip, ['ccore_images/chat_1.png']);
    assert.equal(roundtrip.assetMeta['ccore_images/chat_1.png'], undefined);
});

test('coreCharacterModel normalizes entries, bindings (explicit []), and lookup', () => {
    const store = normalizeCoreCharacterStore({
        characters: [
            { id: 'char_a', name: 'RoleA', aliases: ['A', 'RoleA', 'a'], kind: 'main', group: 'G1' },
            { id: 'char_npc', name: 'PasserbyB', aliases: ['NPC-B'], kind: 'npc' },
        ],
        bindings: {
            cardDefaults: { 'CardA.png': ['char_a', 'char_missing'] },
            chatOverrides: { 'CardA.png::ChatEmpty': [] },
        },
    });
    assert.equal(store.characters.length, 2);
    assert.deepEqual(store.characters[0].aliases, ['A']);
    assert.equal(store.characters[1].kind, 'npc');
    assert.deepEqual(store.bindings.cardDefaults['CardA.png'], ['char_a']);
    assert.deepEqual(store.bindings.chatOverrides['CardA.png::ChatEmpty'], []);

    const fromCard = getActiveCoreCharactersFromStore(store, { cardKey: 'CardA.png', chatId: 'CardA.png::Chat1' });
    assert.equal(fromCard.source, 'card');
    assert.deepEqual(fromCard.charIds, ['char_a']);

    const fromChatEmpty = getActiveCoreCharactersFromStore(store, { cardKey: 'CardA.png', chatId: 'CardA.png::ChatEmpty' });
    assert.equal(fromChatEmpty.source, 'chat');
    assert.deepEqual(fromChatEmpty.charIds, []);

    assert.equal(findCoreCharacterInStore(store, 'npc-b')?.id, 'char_npc');
    assert.equal(findCoreCharacterInStore(store, { charId: 'char_a' })?.name, 'RoleA');
});

test('migrateLegacyStoresToCoreCharacters preserves char_xxxx IDs and infers NPCs', () => {
    const legacyImg = {
        characters: [
            {
                id: 'char_main_001',
                name: 'HeroA',
                aliases: ['H-A'],
                group: 'World1',
                imageEnabled: true,
                avatarPath: 'ccore_images/hero_a.jpg',
                fields: { hair: 'short black hair' },
            },
            {
                id: 'char_voice_only_legacy',
                name: 'SpeakerB',
                aliases: [],
                group: '',
                imageEnabled: false,
                fields: {},
            },
        ],
        bindings: {
            cardDefaults: { 'CardA.png': ['char_main_001'] },
            chatOverrides: { 'CardA.png::EmptyChat': [] },
        },
    };
    const legacyVoice = {
        voices: [
            { id: 'v_1', charId: '', name: 'HeroA', aliases: ['Hero'], fish: { referenceId: 'ref_1' } },
            { id: 'v_2', charId: '', name: 'ShopkeeperC', aliases: ['Keeper'], avatarPath: 'ccore_images/c.jpg', fish: { referenceId: 'ref_2' } },
        ],
        bindings: {
            cardDefaults: { 'CardA.png': ['v_2'], 'CardVoiceOnly.png': ['v_2'] },
            chatOverrides: {},
        },
    };

    const mig = migrateLegacyStoresToCoreCharacters({
        imageCharStore: legacyImg,
        voiceProfileStore: legacyVoice,
    });

    assert.equal(mig.migratedFromImage, 2);
    assert.equal(mig.migratedFromVoice, 1);
    const hero = mig.store.characters.find(c => c.id === 'char_main_001');
    assert.ok(hero);
    assert.equal(hero.kind, 'main');
    assert.ok(hero.aliases.includes('Hero'));

    const legacyNpc = mig.store.characters.find(c => c.id === 'char_voice_only_legacy');
    assert.equal(legacyNpc?.kind, 'npc');

    const shopkeeper = mig.store.characters.find(c => c.name === 'ShopkeeperC');
    assert.ok(shopkeeper);
    assert.equal(shopkeeper.kind, 'npc');
    assert.equal(shopkeeper.avatarPath, 'ccore_images/c.jpg');

    // Backfills returned for both matched HeroA and new ShopkeeperC
    assert.equal(mig.voiceCharIdBackfills.find(b => b.voiceId === 'v_1')?.charId, 'char_main_001');
    assert.equal(mig.voiceCharIdBackfills.find(b => b.voiceId === 'v_2')?.charId, shopkeeper.id);

    // Existing CardA binding preserved, EmptyChat explicit [] preserved, missing CardVoiceOnly migrated
    assert.deepEqual(mig.store.bindings.cardDefaults['CardA.png'], ['char_main_001']);
    assert.deepEqual(mig.store.bindings.chatOverrides['CardA.png::EmptyChat'], []);
    assert.deepEqual(mig.store.bindings.cardDefaults['CardVoiceOnly.png'], [shopkeeper.id]);
});

test('buildCharLibDirectory excludes fieldless NPCs and resolveVoicesFromActiveCharacters maps them', () => {
    const chars = [
        { id: 'c1', name: 'MainRole', kind: 'main', imageEnabled: true, fields: { hair: 'brown hair' } },
        { id: 'c2', name: 'VoiceNpc', kind: 'npc', imageEnabled: true, fields: {} },
        { id: 'c3', name: 'DisabledRole', kind: 'main', imageEnabled: false, fields: { hair: 'blue hair' } },
        { id: 'c4', name: 'DrawnNpc', kind: 'npc', imageEnabled: true, fields: { hair: 'grey hair' } },
    ];
    const fields = [{ id: 'hair', key: 'hair', group: 'base', role: 'positive', default: 'on', when: {} }];
    const dir = buildCharLibDirectory(chars, fields, chars);
    assert.ok(dir.includes('MainRole'));
    assert.ok(!dir.includes('VoiceNpc'));
    assert.ok(!dir.includes('DisabledRole'));
    assert.ok(dir.includes('DrawnNpc'));

    const voiceDoc = {
        voices: [
            { id: 'v_npc', charId: 'c2', name: 'VoiceNpc', fish: { referenceId: 'ref_npc' } },
        ],
    };
    const coreActive = { source: 'card', characters: [{ id: 'c2', name: 'VoiceNpc', aliases: [], avatarPath: '' }] };
    const mapped = resolveVoicesFromActiveCharacters(voiceDoc, coreActive);
    assert.equal(mapped.voices.length, 1);
    assert.equal(mapped.voices[0].fish.referenceId, 'ref_npc');
});

test('createEmptyCoreCharacterStore returns clean schema v1', () => {
    const empty = createEmptyCoreCharacterStore();
    assert.equal(empty.schemaVersion, 1);
    assert.deepEqual(empty.characters, []);
    assert.deepEqual(empty.bindings, { cardDefaults: {}, chatOverrides: {} });
});

console.log(`\nALL ${passed} PHASE 2 TESTS PASSED`);
