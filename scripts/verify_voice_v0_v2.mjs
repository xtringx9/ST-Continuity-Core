// scripts/verify_voice_v0_v2.mjs
// 配音（TTS）V0 → V2 纯逻辑单测（零 ST 运行时依赖）。

import assert from 'node:assert/strict';

import {
    VOICE_GEN_NAME,
    SPECIAL_GENERATOR_NAMES,
    NON_META_VERSION_KEYS,
    isSpecialGenerator,
    kindOfGenerator,
    writeVersionTextOnNode,
    writeVersionMetaOnNode,
} from '../src/core/floorVersionModel.js';
import { validateGeneratorConfig } from '../src/config/generatorConfigTemplate.js';
import { resolveScopeAsyncConfigCore } from '../src/config/asyncConfigTemplate.js';
import {
    generateAudioId,
    normalizeAudioFormat,
    buildAudioFileName,
    toAudioFetchUrl,
} from '../src/services/voice/audioPathCore.js';
import {
    createDefaultVoiceConfig,
    normalizeVoiceConfig,
    validateVoiceConfig,
    resolveEffectiveVoiceTargetLanguage,
} from '../src/config/voiceConfigTemplate.js';
import { normalizeCharacterEntry } from '../src/services/image/imageCharacterModel.js';
import { buildCharLibDirectory } from '../src/services/image/characterResolverCore.js';
import {
    normalizeVoiceProfileStore,
    normalizeVoiceEntry,
    getActiveVoicesFromStore,
    findVoiceInStore,
    findVoiceForCharacter,
    resolveVoicesFromActiveCharacters,
    formatVoiceLibCatalog,
    isVoiceProfileConfigured,
} from '../src/services/voice/voiceProfileModel.js';
import {
    formatFishUtteranceText,
    buildFishTtsUrl,
    buildFishCorsProxyUrl,
    buildFishTtsRequest,
} from '../src/services/voice/fishAudioPayload.js';
import {
    normalizeAudioRecord,
    normalizeVoiceSlot,
    normalizeVoicePlan,
} from '../src/services/voice/voicePlanModel.js';
import {
    parseVoicePlanText,
    serializeVoicePlanToTags,
    formatVoicePlanSummary,
    preserveAudiosOnEditedSlots,
    countOtherChatAudioRefs,
} from '../src/services/voice/voicePlanParser.js';
import {
    IMAGE_CARD_ATTR,
    VOICE_CARD_ATTR,
    collectPlainTextFromNode,
    extractDomParagraphs,
    findAllQuoteMatches,
} from '../src/services/image/paragraphAnchor.js';
import {
    locateSentenceRangeInText,
    resolveNonOverlappingSentenceRanges,
    extractDialogueSpansInText,
    resolveSlotsToParagraphTargets,
    findNonMarkdownWidgetContainer,
    sortVoiceSlotsByReadingOrder,
} from '../src/services/voice/sentenceMatcherCore.js';
import {
    DEFAULT_VOICE_PROMPT_LABEL,
    DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL,
    DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL,
    DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL,
    buildDefaultVoicePlanPrompt,
    buildDefaultVoicePlanPromptTemplate,
    buildDefaultOptimizeVoicePlanPromptTemplate,
    buildDefaultPronunciationVoicePlanPromptTemplate,
    buildDefaultSupplementVoicePlanPromptTemplate,
    DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL,
    buildDefaultVoiceSlotEditPrompt,
    expandVoiceSlotEditPrompt,
    expandVoicePlanPlaceholders,
} from '../src/services/voice/voicePlanPromptCore.js';
import {
    DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL,
    buildDefaultCharOutfitComboPrompt,
    expandCharacterAiPrompt,
    parseMixedCharacterAndOutfitAiOutput,
} from '../src/services/image/characterAiPromptCore.js';
import {
    expandOutfitAiPrompt,
    parseOutfitAiOutput,
} from '../src/services/image/outfitAiPromptCore.js';
import {
    normalizeOutfitEntry,
    setOutfitPreviewCharLink,
} from '../src/services/image/imageOutfitModel.js';
import { collectOutfitTryOnAssets } from '../src/services/image/ccoreMediaCore.js';
import {
    POST_ACTION_TYPES,
    normalizePromptPostAction,
    mergeVoicePlansBySlotIdCore,
    mergeVoicePlansAppendCore,
    buildLinkedVoicePlanPairCore,
} from '../src/services/postActionCore.js';
import {
    createEmptyVoiceIndex,
    collectChatCcoreVoices,
    upsertAudioInVoiceIndex,
    replaceChatRefsInVoiceIndex,
    countOtherVoiceRefsInIndex,
    findOrphanVoiceEntries,
    batchUpdateVoiceIndexMetadata,
} from '../src/services/voice/voiceIndexCore.js';
import {
    getExtraVoicePlanIdsFromVersion,
    getActiveExtraVoicePlanFromVersion,
    appendExtraVoicePlanOnVersion,
    writeExtraVoicePlanOnVersion,
    setActiveExtraVoicePlanOnVersion,
    deleteExtraVoicePlanOnVersion,
} from '../src/services/voice/extraVoiceBucketCore.js';
import {
    stripFishStyleTags,
    resolveGptSovitsRefForEmotion,
    buildGptSovitsRequest,
} from '../src/services/voice/gptSovitsPayload.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
        console.log(`✅ PASS: ${name}`);
    } catch (err) {
        failed += 1;
        console.error(`❌ FAIL: ${name}`);
        console.error('  ', err?.stack || err?.message || err);
    }
}

// 1. floorVersionModel & validateGeneratorConfig
test('VOICE_GEN_NAME 注册与特殊 generator 过滤', () => {
    assert.equal(VOICE_GEN_NAME, 'voices');
    assert.equal(SPECIAL_GENERATOR_NAMES.has('voices'), true);
    assert.equal(NON_META_VERSION_KEYS.has('voices'), true);
    assert.equal(isSpecialGenerator('voices'), true);
    assert.equal(kindOfGenerator('voices'), 'voices');

    const bad = validateGeneratorConfig({
        generators: [{ id: 1, name: 'voices', displayName: '配音' }],
    });
    assert.equal(bad.isValid, false);
});

test('writeVersionTextOnNode / writeVersionMetaOnNode 保留同级 voices', () => {
    const voiceBucket = { swipe_id: 0, swipes: { '0': { text: '', source: 'ai', slots: [] } } };
    const node = {
        swipe_id: 0,
        swipes: { '0': { text: '番外原文', createdAt: 100, voices: voiceBucket } },
    };
    assert.equal(writeVersionTextOnNode(node, 0, '修改后番外'), true);
    assert.deepEqual(node.swipes['0'].voices, voiceBucket);
    assert.equal(writeVersionMetaOnNode(node, 0, { promptIds: ['p1'] }), true);
    assert.deepEqual(node.swipes['0'].voices, voiceBucket);
    assert.deepEqual(node.swipes['0'].promptIds, ['p1']);
});

// 2. asyncConfigTemplate
test('resolveScopeAsyncConfigCore 解析 voices scope enabled 与覆写', () => {
    const globalCfg = {
        generationMode: 'pipeline',
        presetName: 'Base',
        scopes: {
            voices: {
                overrides: {
                    generationMode: 'raw',
                    showDebug: false,
                },
            },
        },
    };
    const resolvedOff = resolveScopeAsyncConfigCore(globalCfg, 'voices', { voiceConfig: { enabled: false } });
    assert.equal(resolvedOff.enabled, false);
    assert.equal(resolvedOff.generationMode, 'raw');
    assert.equal(resolvedOff.showDebug, false);
    assert.equal(resolvedOff.presetName, 'Base');

    const resolvedOn = resolveScopeAsyncConfigCore(globalCfg, 'voices', { voiceConfig: { enabled: true } });
    assert.equal(resolvedOn.enabled, true);
});

// 3. audioPathCore
test('audioPathCore 文件名与 URL 规则兼容 ST validateAssetFileName', () => {
    const id = generateAudioId();
    assert.match(id, /^aud_[a-z0-9]+_[a-z0-9]+$/);
    assert.equal(normalizeAudioFormat('audio/mpeg; codecs=mp3'), 'mp3');
    assert.equal(normalizeAudioFormat('OGG'), 'ogg');
    assert.equal(normalizeAudioFormat('audio/x-wav'), 'wav');
    assert.equal(normalizeAudioFormat('unknown'), 'mp3');

    const built = buildAudioFileName('aud_abc_123', 'mp3');
    assert.equal(built.fileName, 'ccore_aud_abc_123.mp3');
    assert.match(built.fileName, /^[a-zA-Z0-9_\-.]+$/);

    const builtNoPrefix = buildAudioFileName('xyz_99', 'ogg');
    assert.equal(builtNoPrefix.fileName, 'ccore_aud_xyz_99.ogg');

    assert.equal(toAudioFetchUrl('user/files/ccore_aud_abc_123.mp3'), '/user/files/ccore_aud_abc_123.mp3');
    assert.equal(toAudioFetchUrl('\\user\\files\\a b.mp3'), '/user/files/a%20b.mp3');
    assert.equal(toAudioFetchUrl(''), '');
});

// 4. voiceConfigTemplate
test('voiceConfigTemplate 默认值、夹紧与校验', () => {
    const def = createDefaultVoiceConfig();
    assert.equal(def.enabled, false);
    assert.equal(def.provider, 'fish');
    assert.equal(def.fish.model, 's3-pro-free');
    assert.equal(def.playback.autoSynthesizeOnPlan, false);
    assert.equal(def.playback.autoPlayOnSynthesize, false);
    assert.deepEqual(def.prompt.promptGroupIds, []);
    assert.equal(def.prompt.planDefaultPromptId, '');
    assert.equal(def.prompt.defaultGroupSeeded, false);

    const norm = normalizeVoiceConfig({
        enabled: true,
        fish: { mode: 'invalid', mp3Bitrate: 150, format: 'flac', endpoint: '' },
        playback: { volume: 3, gapMs: -50 },
        prompt: {
            promptGroupIds: ['grp_1', ' ', 'grp_1', 'grp_2'],
            planDefaultPromptId: ' prm_1 ',
            defaultGroupSeeded: true,
            recentFloors: 99,
            targetLanguage: 'ja',
        },
        gptsovits: { speedFactor: 9.9 },
    });
    assert.equal(norm.fish.mode, 'direct');
    assert.equal(norm.fish.mp3Bitrate, 128);
    assert.equal(norm.fish.format, 'mp3');
    assert.equal(norm.fish.endpoint, 'https://api.fish.audio');
    assert.equal(norm.playback.volume, 1);
    assert.equal(norm.playback.gapMs, 0);
    assert.deepEqual(norm.prompt.promptGroupIds, ['grp_1', 'grp_2']);
    assert.equal(norm.prompt.planDefaultPromptId, 'prm_1');
    assert.equal(norm.prompt.defaultGroupSeeded, true);
    assert.equal(norm.prompt.recentFloors, 20);
    assert.equal(norm.prompt.targetLanguage, 'ja');
    assert.equal(norm.gptsovits.speedFactor, 2);

    assert.equal(validateVoiceConfig(norm).isValid, true);
    assert.equal(validateVoiceConfig(norm).warnings.length, 1);

    const bad = validateVoiceConfig({
        enabled: true,
        provider: 'fish',
        fish: { mode: 'direct', endpoint: 'ftp://bad', format: 'mp3', mp3Bitrate: 999, latency: 'fast' },
        playback: { volume: 2, gapMs: 9000 },
    });
    assert.equal(bad.isValid, false);
    assert.ok(bad.errors.length >= 4);

    // Free 与自定义模型名校验
    const freeCfg = normalizeVoiceConfig({ enabled: true, fish: { model: 's3-pro-free', apiKey: 'k' } });
    assert.equal(freeCfg.fish.model, 's3-pro-free');
    assert.equal(validateVoiceConfig(freeCfg).isValid, true);

    const freeCfg2 = normalizeVoiceConfig({ enabled: true, fish: { model: 's2.1-pro-free', apiKey: 'k' } });
    assert.equal(freeCfg2.fish.model, 's2.1-pro-free');
    assert.equal(validateVoiceConfig(freeCfg2).isValid, true);

    const customCfg = normalizeVoiceConfig({ enabled: true, fish: { model: 'my-custom-fish-v4', apiKey: 'k' } });
    assert.equal(customCfg.fish.model, 'my-custom-fish-v4');
    assert.equal(validateVoiceConfig(customCfg).isValid, true);
});

// 5. voiceProfileModel
test('voiceProfileModel 绑定优先级、查找与目录格式化', () => {
    const store = normalizeVoiceProfileStore({
        voices: [
            {
                id: 'voice_a',
                name: '角色A',
                aliases: ['小A', 'Alice'],
                hint: '清冷女声',
                fish: { referenceId: 'ref_a', speed: 0.95 },
                gptsovits: { emotionRefs: { sad: { refAudioPath: 'a.wav', promptText: 'hi', promptLang: 'zh' } } },
            },
            {
                id: 'voice_b',
                name: '旁白',
                hint: '低沉男声',
                fish: { referenceId: 'ref_b' },
            },
        ],
        bindings: {
            cardDefaults: { card1: ['voice_a', 'voice_b'] },
            chatOverrides: { 'card1::chat1': ['voice_b'], 'card1::chat_empty': [] },
        },
    });

    assert.deepEqual(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat2' }).voiceIds, ['voice_a', 'voice_b']);
    assert.equal(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat2' }).source, 'card');
    assert.deepEqual(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat1' }).voiceIds, ['voice_b']);
    assert.equal(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat1' }).source, 'chat');
    assert.deepEqual(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat_empty' }).voiceIds, []);
    assert.equal(getActiveVoicesFromStore(store, { cardKey: 'card1', chatId: 'card1::chat_empty' }).source, 'chat');
    assert.equal(getActiveVoicesFromStore(store, { cardKey: 'cardX', chatId: 'x' }).source, 'none');

    assert.equal(findVoiceInStore(store, { voiceId: 'voice_a' })?.name, '角色A');
    assert.equal(findVoiceInStore(store, 'alice')?.id, 'voice_a');
    assert.equal(findVoiceInStore(store, '不存在'), null);

    const catalog = formatVoiceLibCatalog(store.voices);
    assert.equal(catalog, '[voicelib|name:角色A|alias:小A,Alice|emotions:neutral,sad|hint:清冷女声]\n[voicelib|name:旁白|emotions:neutral|hint:低沉男声]');
});

test('voiceProfileModel charId 关联与共享角色库激活映射（选项 A）', () => {
    const entry = normalizeVoiceEntry({ id: 'v1', charId: ' char_a ', name: '角色A', fish: { referenceId: 'ref_a' } });
    assert.equal(entry.charId, 'char_a');

    const store = normalizeVoiceProfileStore({
        voices: [
            { id: 'v_linked', charId: 'char_1', name: '旧名甲', aliases: ['OldA'], hint: '清冷', fish: { referenceId: 'ref_1' } },
            { id: 'v_legacy', name: '角色乙', aliases: ['小乙'], hint: '低沉', fish: { referenceId: 'ref_2' } },
        ],
    });

    assert.equal(findVoiceForCharacter(store.voices, { id: 'char_1', name: '改名甲' })?.id, 'v_linked');
    assert.equal(findVoiceForCharacter(store.voices, { id: 'char_2', name: '角色乙' })?.id, 'v_legacy');
    assert.equal(findVoiceForCharacter(store.voices, { id: 'char_3', name: 'CharB', aliases: ['小乙'] })?.id, 'v_legacy');
    assert.equal(findVoiceForCharacter(store.voices, { id: 'char_x', name: '未知角色' }), null);

    // source === 'none' 返回 null（交由调用方回退）
    assert.equal(resolveVoicesFromActiveCharacters(store, { source: 'none', characters: [] }), null);

    // 空聊天覆盖保留空数组语义
    const emptyOverride = resolveVoicesFromActiveCharacters(store, { source: 'chat', characters: [] });
    assert.deepEqual(emptyOverride, { voices: [], voiceIds: [], source: 'chat' });

    // 卡片激活角色映射到已有声线 + 未配置角色自动合成兜底条目
    const mapped = resolveVoicesFromActiveCharacters(store, {
        source: 'card',
        characters: [
            { id: 'char_1', name: '新名甲', aliases: ['NewA'], avatarPath: 'user/images/a.png' },
            { id: 'char_2', name: '角色乙', aliases: ['RoleB'], avatarPath: '' },
            { id: 'char_new', name: '路人乙', aliases: ['B'], avatarPath: '' },
        ],
    });
    assert.equal(mapped.source, 'card');
    assert.equal(mapped.voices.length, 3);
    assert.equal(mapped.voices[0].id, 'v_linked');
    assert.equal(mapped.voices[0].name, '新名甲');
    assert.equal(mapped.voices[0].fish.referenceId, 'ref_1');
    assert.ok(mapped.voices[0].aliases.includes('NewA'));
    assert.ok(mapped.voices[0].aliases.includes('OldA'));
    assert.equal(mapped.voices[1].fish.referenceId, 'ref_2');
    assert.equal(mapped.voices[2].id, 'char_new');
    assert.equal(mapped.voices[2].charId, 'char_new');
    assert.equal(mapped.voices[2].fish.referenceId, '');
});

// 6. fishAudioPayload
test('fishAudioPayload 标签转换与请求构造', () => {
    assert.equal(formatFishUtteranceText({ text: '[sigh] 你好', emotion: 'sad', tags: ['whisper'], model: 's2-pro' }), '[sigh] 你好');
    assert.equal(formatFishUtteranceText({ text: '你好', emotion: 'sad', tags: [], model: 's2-pro' }), '[sad] 你好');
    assert.equal(formatFishUtteranceText({ text: '你好', emotion: 'sad', tags: ['sigh', 'whisper'], model: 's2-pro' }), '[sigh][whisper] 你好');
    assert.equal(formatFishUtteranceText({ text: '[sigh] 你好', emotion: 'sad', model: 's1' }), '(sigh) 你好');
    assert.equal(formatFishUtteranceText({ text: '你好', emotion: 'happy', model: 's1' }), '(happy) 你好');
    assert.equal(formatFishUtteranceText({ text: '你好', emotion: 'sad', model: 's3-pro-free' }), '[sad] 你好');
    assert.equal(formatFishUtteranceText({ text: '你好', emotion: 'sad', model: 'my-custom-fish-v4' }), '[sad] 你好');

    assert.equal(buildFishTtsUrl('https://api.fish.audio/'), 'https://api.fish.audio/v1/tts');
    assert.equal(buildFishTtsUrl('https://api.fish.audio/v1/tts'), 'https://api.fish.audio/v1/tts');
    assert.equal(buildFishCorsProxyUrl('https://api.fish.audio'), '/proxy/https%3A%2F%2Fapi.fish.audio%2Fv1%2Ftts');

    const reqMp3 = buildFishTtsRequest({ text: 'Hi', referenceId: 'ref1', model: 's2-pro', format: 'mp3', mp3Bitrate: 192, latency: 'balanced', speed: 1.15 });
    assert.equal(reqMp3.headers.model, 's2-pro');
    assert.equal(reqMp3.body.reference_id, 'ref1');
    assert.equal(reqMp3.body.mp3_bitrate, 192);
    assert.equal(reqMp3.body.prosody.speed, 1.15);
    assert.equal(reqMp3.body.prosody.volume, 0);

    const reqWav = buildFishTtsRequest({ text: 'Hi', referenceId: '', format: 'wav', mp3Bitrate: 128 });
    assert.equal('reference_id' in reqWav.body, false);
    assert.equal('mp3_bitrate' in reqWav.body, false);
    assert.equal(reqWav.body.normalize, true);
    assert.equal('language' in reqWav.body, false);

    const reqJa = buildFishTtsRequest({ text: '東雲。', referenceId: 'ref1', language: 'ja' });
    assert.equal(reqJa.body.language, 'ja');
    assert.equal(reqJa.body.normalize, true);

    const reqAuto = buildFishTtsRequest({ text: 'Hi', referenceId: 'ref1', language: 'auto' });
    assert.equal('language' in reqAuto.body, false);

    const reqSame = buildFishTtsRequest({ text: 'Hi', referenceId: 'ref1', language: 'same' });
    assert.equal('language' in reqSame.body, false);
});

test('isVoiceProfileConfigured 严格校验音色配置状态', () => {
    assert.equal(isVoiceProfileConfigured(null, 'fish'), false);
    assert.equal(isVoiceProfileConfigured({ name: '空角色', fish: { referenceId: '   ' } }, 'fish'), false);
    assert.equal(isVoiceProfileConfigured({ name: '已配角色', fish: { referenceId: 'ref_123' } }, 'fish'), true);
    assert.equal(isVoiceProfileConfigured({ name: '空GPT', gptsovits: { defaultRef: { refAudioPath: '' } } }, 'gptsovits'), false);
    assert.equal(isVoiceProfileConfigured({ name: '已配GPT', gptsovits: { defaultRef: { refAudioPath: 'a.wav' } } }, 'gptsovits'), true);
});

// 7. voicePlanModel & voicePlanParser
test('voicePlanModel 拒绝 base64 音频路径', () => {
    assert.equal(normalizeAudioRecord({ audioId: 'a1', path: 'data:audio/mp3;base64,AAAA' }), null);
    const slot = normalizeVoiceSlot({
        slotId: 'v1',
        audios: [
            { audioId: 'a1', path: 'data:audio/mp3;base64,AAAA' },
            { audioId: 'a2', path: 'user/files/ccore_aud_a2.mp3', format: 'mp3', durationMs: 1234.6 },
        ],
    });
    assert.equal(slot.audios.length, 1);
    assert.equal(slot.audios[0].audioId, 'a2');
    assert.equal(slot.audios[0].durationMs, 1235);
    assert.equal(slot.activeAudioId, 'a2');
});

test('voicePlanParser 解析单块多句、多块、台词特殊字符与跨语种锚点', () => {
    const paragraphs = [
        { index: 0, text: '窗外下着细雨。' },
        { index: 1, text: '她推开木门，低声说道：“你终于回来了。”' },
        { index: 2, text: '少年笑了笑，答道：“嗯，我回来了。”' },
    ];
    const raw = `
<ccore_voice>
[line|pos:她推开木门，低声说道|at:after|speaker:角色A|emotion:sad|tags:sigh,whisper|speed:0.95|lang:ja]
[sigh] やっと帰ってきたんだね……[whisper] A|B:C もう来ないのかと思った。

[line|pos:少年笑了笑，答道|at:after|speaker:少年|emotion:warm|lang:zh]
[chuckle] 嗯，我回来了。
</ccore_voice>

<ccore_voice>
[line|pos:窗外下着细雨|at:before|speaker:旁白|lang:zh]
雨声淅沥。
</ccore_voice>`;

    const res = parseVoicePlanText(raw, {
        paragraphs,
        defaultLang: 'zh',
        resolveVoiceRef: (name) => (name === '角色A' ? { id: 'voice_a', name: '角色A' } : null),
    });
    assert.equal(res.errors.length, 0);
    assert.equal(res.slots.length, 3);
    assert.equal(res.slots[0].anchor.para, 1);
    assert.equal(res.slots[0].utterance.speakerRef.voiceId, 'voice_a');
    assert.equal(res.slots[0].utterance.lang, 'ja');
    assert.equal(res.slots[0].utterance.text, '[sigh] やっと帰ってきたんだね……[whisper] A|B:C もう来ないのかと思った。');
    assert.equal(res.slots[1].anchor.para, 2);
    assert.equal(res.slots[2].anchor.para, 0);
    assert.equal(res.slots[2].anchor.at, 'before');

    // 往返序列化再解析（每个槽位独立一个 <ccore_voice> 块）
    const plan = normalizeVoicePlan({ source: 'ai', slots: res.slots });
    const serialized = serializeVoicePlanToTags(plan);
    const openBlockCount = (serialized.match(/<ccore_voice>/g) || []).length;
    const closeBlockCount = (serialized.match(/<\/ccore_voice>/g) || []).length;
    assert.equal(openBlockCount, res.slots.length);
    assert.equal(closeBlockCount, res.slots.length);
    const reparsed = parseVoicePlanText(serialized, { paragraphs });
    assert.equal(reparsed.errors.length, 0);
    assert.equal(reparsed.slots.length, 3);
    assert.equal(reparsed.slots[0].slotId, res.slots[0].slotId);
    assert.equal(reparsed.slots[0].utterance.text, res.slots[0].utterance.text);

    // 编辑保留既有音频指针
    const prevSlots = [
        {
            ...res.slots[0],
            audios: [{ audioId: 'aud_keep', path: 'user/files/ccore_aud_keep.mp3', format: 'mp3', durationMs: 2000, provider: 'fish', createdAt: 1 }],
            activeAudioId: 'aud_keep',
        },
    ];
    const preserved = preserveAudiosOnEditedSlots(reparsed.slots, prevSlots, { explicitSlotIds: reparsed.explicitSlotIds });
    assert.equal(preserved[0].audios.length, 1);
    assert.equal(preserved[0].activeAudioId, 'aud_keep');
    assert.equal(preserved[1].audios.length, 0);
});

test('countOtherChatAudioRefs 精确统计跨楼层/番外共享引用', () => {
    const sharedPath = 'user/files/ccore_aud_shared.mp3';
    const messages = [
        {
            ccore: {
                generators: {
                    voices: {
                        '0': {
                            swipes: {
                                '0': {
                                    slots: [{ slotId: 'v1', audios: [{ audioId: 'a1', path: sharedPath }] }],
                                },
                                '1': {
                                    slots: [{ slotId: 'v1', audios: [{ audioId: 'a2', path: sharedPath }] }],
                                },
                            },
                        },
                    },
                    side_story: {
                        '0': {
                            swipes: {
                                '0': {
                                    text: '番外',
                                    voices: {
                                        swipes: {
                                            '0': { slots: [{ slotId: 'v9', audios: [{ audioId: 'a9', path: sharedPath }] }] },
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

    assert.equal(
        countOtherChatAudioRefs(messages, sharedPath, { mesId: 0, outerSwipeId: 0, planSwipeId: 0, slotId: 'v1', audioId: 'a1', extraGenName: '' }),
        2,
    );
});

// 8. paragraphAnchor 跳过配音与配图卡片
test('paragraphAnchor 同时跳过 data-ccore-voice-card 与 data-ccore-image-card', () => {
    const makeEl = (tag, attrs = {}, children = []) => ({
        nodeType: 1,
        nodeName: tag,
        childNodes: children,
        hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
        getAttribute: (k) => attrs[k] ?? null,
    });
    const makeText = (textContent) => ({ nodeType: 3, textContent });

    const root = makeEl('DIV', {}, [
        makeEl('DIV', { [VOICE_CARD_ATTR]: 'floor-bar' }, [makeText('顺序连播本楼')]),
        makeEl('P', {}, [
            makeText('第一段正文'),
            makeEl('SPAN', { [VOICE_CARD_ATTR]: '1' }, [makeText('胶囊文本')]),
        ]),
        makeEl('DIV', { [IMAGE_CARD_ATTR]: '1' }, [makeText('图片卡片')]),
        makeEl('P', {}, [makeText('第二段正文')]),
    ]);

    assert.equal(collectPlainTextFromNode(root), '第一段正文第二段正文');
    const paras = extractDomParagraphs(root);
    assert.equal(paras.length, 2);
    assert.equal(paras[0].text, '第一段正文');
    assert.equal(paras[1].text, '第二段正文');
});

// 9. voicePlanPromptCore
test('voicePlanPromptCore 中译日规则与宏展开', () => {
    const tpl = buildDefaultVoicePlanPrompt({
        targetLanguage: 'ja',
        includeNarration: true,
        voiceLibText: '[voicelib|name:角色A]',
    });
    assert.ok(tpl.includes('跨语种配音要求'));
    assert.ok(tpl.includes('严格保留正文原语言'));
    assert.ok(tpl.includes('speaker:旁白'));
    const expanded = expandVoicePlanPlaceholders(tpl, {
        targetLanguage: 'ja',
        voiceLibText: '[voicelib|name:角色A]',
    });
    assert.ok(expanded.includes('lang:ja'));
    assert.ok(expanded.includes('[voicelib|name:角色A]'));
    assert.equal(expanded.includes('{{ccore_voice::'), false);

    assert.equal(DEFAULT_VOICE_PROMPT_LABEL, '默认配音规划');
    const libTpl = buildDefaultVoicePlanPromptTemplate();
    assert.ok(libTpl.includes('{{ccore_voice::target_lang_rule}}'));
    assert.ok(libTpl.includes('{{ccore_voice::narration_rule}}'));
    const expSame = expandVoicePlanPlaceholders(libTpl, {
        targetLanguage: 'same',
        includeNarration: false,
        voiceLibText: '[voicelib|name:角色B]',
    });
    assert.ok(expSame.includes('lang:auto'));
    assert.ok(expSame.includes('每一句'));
    assert.ok(expSame.includes('心声'));
    assert.ok(expSame.includes('跳过纯环境/动作旁白'));
    assert.ok(expSame.includes('[voicelib|name:角色B]'));
    assert.equal(expSame.includes('{{ccore_voice::'), false);

    const expJaNarr = expandVoicePlanPlaceholders(libTpl, {
        targetLanguage: 'ja',
        includeNarration: true,
        voiceLibText: '',
    });
    assert.ok(expJaNarr.includes('跨语种配音要求'));
    assert.ok(expJaNarr.includes('speaker:旁白'));
    assert.ok(expJaNarr.includes('lang:ja'));
    assert.equal(expJaNarr.includes('{{ccore_voice::'), false);
    assert.ok(libTpl.includes('严禁'));
    assert.ok(libTpl.includes('）*'));
    assert.ok(libTpl.includes('句首与句中皆可插入'));
    assert.ok(libTpl.includes('<whisper>'));
    assert.ok(libTpl.includes('at:inside'));
    assert.ok(libTpl.includes('严格只放 1 句台词或心声'));
    // 默认规划不再包含假名替换/音素规则与任何具体 IP 人名
    assert.equal(libTpl.includes('<|phoneme_start|>'), false);
    assert.equal(libTpl.includes('优先替换为假名'), false);
});

test('at:inside 当段解析、序列化与摘要往返', () => {
    const paragraphs = [
        { index: 0, text: '今晚七点老地方见' },
        { index: 1, text: '“我马上出门。”' },
    ];
    const raw = `<ccore_voice>
[line|id:v1|pos:今晚七点老地方见|at:inside|speaker:角色A|lang:zh]
今晚七点老地方见。
</ccore_voice>`;
    const parsed = parseVoicePlanText(raw, { paragraphs, defaultLang: 'zh' });
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.slots.length, 1);
    assert.equal(parsed.slots[0].anchor.at, 'inside');
    assert.equal(parsed.slots[0].anchor.para, 0);

    const plan = normalizeVoicePlan({ source: 'ai', slots: parsed.slots });
    const ser = serializeVoicePlanToTags(plan);
    assert.ok(ser.includes('at:inside'));
    const summary = formatVoicePlanSummary(plan);
    assert.ok(summary.includes('当段'));

    const reparsed = parseVoicePlanText(ser, { paragraphs, defaultLang: 'zh' });
    assert.equal(reparsed.slots[0].anchor.at, 'inside');
});

test('paragraphAnchor 与 sentenceMatcherCore 兼容 Markdown 星号并精确扩句', () => {
    const paras = [
        { index: 0, text: '她推开木门，低声说道：“你终于回来了……我还以为你不会来了。”' },
        { index: 1, text: '他垂下眼帘。（原来他早就知道了。）窗外雨声渐急。' },
        { index: 2, text: '少年笑了笑，「ただいま。」然后关上了门。' },
    ];

    // Pass 3: 剥离 ）* 后仍能命中 DOM 纯文本
    const mdHits = findAllQuoteMatches(paras, '他早就知道了。）*');
    assert.equal(mdHits.length, 1);
    assert.equal(mdHits[0].paraIndex, 1);

    // 中文引号扩句
    const r0 = locateSentenceRangeInText(paras[0].text, '你终于回来了……');
    assert.ok(r0);
    assert.equal(paras[0].text.slice(r0.start, r0.end), '“你终于回来了……我还以为你不会来了。”');

    // 带 * 的心声括号扩句
    const r1 = locateSentenceRangeInText(paras[1].text, '他早就知道了。）*');
    assert.ok(r1);
    assert.equal(paras[1].text.slice(r1.start, r1.end), '（原来他早就知道了。）');

    // 日文「...」引号扩句
    const r2 = locateSentenceRangeInText(paras[2].text, 'ただいま');
    assert.ok(r2);
    assert.equal(paras[2].text.slice(r2.start, r2.end), '「ただいま。」');

    // 普通叙述句按句号扩句
    const rNarr = locateSentenceRangeInText(paras[1].text, '窗外雨声');
    assert.ok(rNarr);
    assert.equal(paras[1].text.slice(rNarr.start, rNarr.end), '窗外雨声渐急。');

    // 同段多槽位非重叠分配
    const multi = resolveNonOverlappingSentenceRanges(paras[1].text, [
        { slot: { slotId: 'v1' }, quote: '原来他早就知道了' },
        { slot: { slotId: 'v2' }, quote: '窗外雨声渐急' },
    ]);
    assert.equal(multi.length, 2);
    assert.ok(multi[0].range && multi[1].range);
    assert.ok(multi[0].range.end <= multi[1].range.start);

    // 短台词定位（完整含引号 pos、仅引导语 pos、跨引号边界 pos）
    const shortPara = '他轻声答道：“嗯。”';
    const rsFull = locateSentenceRangeInText(shortPara, '他轻声答道：“嗯。”');
    assert.ok(rsFull);
    assert.equal(shortPara.slice(rsFull.start, rsFull.end), '“嗯。”');

    const rsLead = locateSentenceRangeInText(shortPara, '他轻声答道');
    assert.ok(rsLead);
    assert.equal(shortPara.slice(rsLead.start, rsLead.end), '“嗯。”');

    const rsCross = locateSentenceRangeInText(shortPara, '轻声答道：“嗯');
    assert.ok(rsCross);
    assert.equal(shortPara.slice(rsCross.start, rsCross.end), '“嗯。”');

    const rtFull = locateSentenceRangeInText(paras[1].text, '他垂下眼帘。（原来他早就知道了。）');
    assert.ok(rtFull);
    assert.equal(paras[1].text.slice(rtFull.start, rtFull.end), '（原来他早就知道了。）');
});

test('resolveSlotsToParagraphTargets 按 at 方向跨段落定位对话与心声', () => {
    const paras = [
        { index: 0, text: '“你来了。”她轻轻合上门。' },
        { index: 1, text: '雨点不断敲打着玻璃窗。' },
        { index: 2, text: '“嗯，外面好冷。”（还好带了伞。）' },
        { index: 3, text: '他转身走入客厅，低声答道：“茶已经泡好了。”' },
    ];

    const topSpans = extractDialogueSpansInText(paras[2].text);
    assert.equal(topSpans.length, 2);
    assert.equal(topSpans[0].kind, 'quote');
    assert.equal(topSpans[1].kind, 'thought');

    // at:after 从纯旁白段落 1 向后定位到段落 2 第一句对话；同锚点第二条继续顺延到心声
    const afterTargets = resolveSlotsToParagraphTargets(paras, [
        { slot: { slotId: 'v1' }, anchorParaIndex: 1, quote: '雨点不断敲打着玻璃窗', at: 'after' },
        { slot: { slotId: 'v2' }, anchorParaIndex: 1, quote: '雨点不断敲打着玻璃窗', at: 'after' },
    ]);
    assert.equal(afterTargets[0].paraIndex, 2);
    assert.equal(paras[2].text.slice(afterTargets[0].range.start, afterTargets[0].range.end), '“嗯，外面好冷。”');
    assert.equal(afterTargets[1].paraIndex, 2);
    assert.equal(paras[2].text.slice(afterTargets[1].range.start, afterTargets[1].range.end), '（还好带了伞。）');

    // at:before 从纯旁白段落 1 向前定位到段落 0 对话
    const beforeTargets = resolveSlotsToParagraphTargets(paras, [
        { slot: { slotId: 'v3' }, anchorParaIndex: 1, quote: '雨点不断敲打着玻璃窗', at: 'before' },
    ]);
    assert.equal(beforeTargets[0].paraIndex, 0);
    assert.equal(paras[0].text.slice(beforeTargets[0].range.start, beforeTargets[0].range.end), '“你来了。”');

    // 同段引导语 & 直接命中对话
    const mixedTargets = resolveSlotsToParagraphTargets(paras, [
        { slot: { slotId: 'v4' }, anchorParaIndex: 3, quote: '低声答道', at: 'after' },
        { slot: { slotId: 'v5' }, anchorParaIndex: 0, quote: '你来了', at: 'after' },
    ]);
    assert.equal(mixedTargets[0].paraIndex, 3);
    assert.equal(paras[3].text.slice(mixedTargets[0].range.start, mixedTargets[0].range.end), '“茶已经泡好了。”');
    assert.equal(mixedTargets[1].paraIndex, 0);
    assert.equal(paras[0].text.slice(mixedTargets[1].range.start, mixedTargets[1].range.end), '“你来了。”');
});

test('优化配音方案模板宏展开与保留 id:vN 自动继承旧语音', () => {
    assert.equal(DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL, '优化配音方案');
    const optTpl = buildDefaultOptimizeVoicePlanPromptTemplate();
    assert.ok(optTpl.includes('id:vN'));
    assert.ok(optTpl.includes('{{ccore_voice::plan}}'));
    assert.ok(optTpl.includes('{{ccore_voice::voicelib}}'));
    assert.ok(optTpl.includes('严格只放 1 句台词或心声'));
    assert.equal(optTpl.includes('<|phoneme_start|>'), false);

    assert.equal(DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL, '优化生僻字与读音');
    const pronTpl = buildDefaultPronunciationVoicePlanPromptTemplate();
    assert.ok(pronTpl.includes('<|phoneme_start|>'));
    assert.ok(pronTpl.includes('id:vN'));
    assert.ok(pronTpl.includes('{{ccore_voice::plan}}'));
    assert.ok(pronTpl.includes('しののめ'));
    const pronExpanded = expandVoicePlanPlaceholders(pronTpl, {
        currentPlanText: '<ccore_voice>\n[line|id:v1|pos:a|at:inside|speaker:角色A]\nテスト\n</ccore_voice>',
        voiceLibText: '[voicelib|name:角色A]',
    });
    assert.equal(pronExpanded.includes('{{ccore_voice::'), false);

    const existingPlanText = '<ccore_voice>\n[line|id:v1|pos:旧定位|at:after|speaker:角色A]\n旧台词\n</ccore_voice>';
    const expanded = expandVoicePlanPlaceholders(optTpl, {
        targetLanguage: 'ja',
        includeNarration: false,
        currentPlanText: existingPlanText,
        voiceLibText: '[voicelib|name:角色A]',
    });
    assert.ok(expanded.includes(existingPlanText));
    assert.ok(expanded.includes('lang:ja'));
    assert.ok(expanded.includes('[voicelib|name:角色A]'));
    assert.equal(expanded.includes('{{ccore_voice::'), false);

    // 即使 pos 和台词都被优化改写，只要保留 id:v1，旧语音仍可自动衔接
    const prevSlots = [
        {
            slotId: 'v1',
            anchor: { quote: '旧定位', para: 0, occurrence: 0, at: 'after' },
            utterance: { speakerRef: { voiceId: 'va', name: '角色A' }, text: '旧台词', emotion: 'neutral', tags: [], lang: 'ja', speed: 1 },
            audios: [{ audioId: 'aud_old_1', path: 'user/files/ccore_aud_old_1.mp3', format: 'mp3', durationMs: 1500, provider: 'fish', createdAt: 1 }],
            activeAudioId: 'aud_old_1',
        },
    ];
    const optimizedRaw = `<ccore_voice>
[line|id:v1|pos:新精准定位|at:after|speaker:角色A|emotion:nervous|tags:sigh|speed:0.95|lang:ja]
[nervous] あ、あの… [sigh] 新しい台詞。
</ccore_voice>

<ccore_voice>
[line|pos:补充遗漏台词|at:after|speaker:角色A|lang:ja]
[softly] 追加の台詞。
</ccore_voice>`;
    const parsedOpt = parseVoicePlanText(optimizedRaw, { defaultLang: 'ja' });
    assert.deepEqual(parsedOpt.explicitSlotIds, ['v1']);
    const merged = preserveAudiosOnEditedSlots(parsedOpt.slots, prevSlots, {
        explicitSlotIds: parsedOpt.explicitSlotIds,
    });
    assert.equal(merged.length, 2);
    assert.equal(merged[0].slotId, 'v1');
    assert.equal(merged[0].audios.length, 1);
    assert.equal(merged[0].activeAudioId, 'aud_old_1');
    assert.equal(merged[1].audios.length, 0);
});

test('resolveSlotsToParagraphTargets 支持 <em> 双语心声整段与 at:inside 无引号消息', () => {
    const emStart = '他垂下眼帘。'.length;
    const emText = 'きっと大丈夫……（一定没问题的……）';
    const paras = [
        {
            index: 0,
            text: `他垂下眼帘。${emText}`,
            emSpans: [{ start: emStart, end: emStart + emText.length }],
        },
        {
            index: 1,
            text: '今晚七点老地方见',
            emSpans: [],
        },
        {
            index: 2,
            text: '“我马上出门。”',
            emSpans: [],
        },
    ];

    // 即使 pos 只摘了括号里的中文翻译，也必须命中完整 <em> 双语心声整段
    const emTargets = resolveSlotsToParagraphTargets(paras, [
        { slot: { slotId: 'v1' }, anchorParaIndex: 0, quote: '一定没问题的……', at: 'inside' },
    ]);
    assert.equal(emTargets[0].paraIndex, 0);
    assert.equal(emTargets[0].range.kind, 'em');
    assert.equal(paras[0].text.slice(emTargets[0].range.start, emTargets[0].range.end), emText);

    // at:inside 在无引号自定义手机消息段落（para 1）上必须停留在 para 1，绝不跳去 para 2 对话
    const phoneTargets = resolveSlotsToParagraphTargets(paras, [
        { slot: { slotId: 'v2' }, anchorParaIndex: 1, quote: '今晚七点老地方见', at: 'inside' },
    ]);
    assert.equal(phoneTargets[0].paraIndex, 1);
    assert.equal(paras[1].text.slice(phoneTargets[0].range.start, phoneTargets[0].range.end), '今晚七点老地方见');
});

test('voiceProfileModel nameReading 保留音素竖线并写入 voicelib', () => {
    const phoneme = '<|phoneme_start|>shi0no1no0me0<|phoneme_end|>';
    const vWithReading = normalizeVoiceEntry({ id: 'v1', name: '角色甲', nameReading: phoneme, hint: '温柔男声' });
    const vEmpty = normalizeVoiceEntry({ id: 'v2', name: '角色乙', nameReading: '', hint: '冷淡' });
    assert.equal(vWithReading.nameReading, phoneme);
    assert.equal(vEmpty.nameReading, '');

    const out = formatVoiceLibCatalog([vWithReading, vEmpty]);
    assert.ok(out.includes(`[voicelib|name:角色甲|reading:${phoneme}|emotions:neutral|hint:温柔男声]`));
    assert.ok(out.includes('[voicelib|name:角色乙|emotions:neutral|hint:冷淡]'));
    assert.equal(out.includes('reading:|'), false);
});

test('postActionCore voice_plan_merge 原地合并与追加去重', () => {
    assert.ok(POST_ACTION_TYPES.includes('voice_plan_merge'));
    const pa = normalizePromptPostAction({ type: 'voice_plan_merge', writeMode: 'replace_by_id' });
    assert.equal(pa.type, 'voice_plan_merge');
    assert.equal(pa.writeMode, 'replace_by_id');

    const targetPlan = normalizeVoicePlan({
        source: 'ai',
        slots: [
            {
                slotId: 'v1',
                anchor: { quote: '旧定位', para: 0, occurrence: 0, at: 'inside' },
                utterance: { speakerRef: { voiceId: 'va', name: '角色A' }, text: '旧台词', lang: 'ja' },
                audios: [{ audioId: 'a1', path: 'user/files/ccore_aud_a1.mp3', format: 'mp3', durationMs: 1200 }],
                activeAudioId: 'a1',
            },
        ],
    });
    const sourcePlan = normalizeVoicePlan({
        source: 'ai',
        slots: [
            {
                slotId: 'v1',
                anchor: { quote: '新定位', para: 1, occurrence: 0, at: 'inside' },
                utterance: { speakerRef: { voiceId: 'va', name: '角色A' }, text: '[sigh] 新台词', lang: 'ja' },
            },
            {
                slotId: 'v2',
                anchor: { quote: '新增台词', para: 2, occurrence: 0, at: 'inside' },
                utterance: { speakerRef: { voiceId: 'vb', name: '角色B' }, text: '追加句', lang: 'ja' },
            },
        ],
    });

    const merged = mergeVoicePlansBySlotIdCore(targetPlan, sourcePlan, { defaultLang: 'ja' });
    assert.equal(merged.updatedCount, 1);
    assert.equal(merged.addedCount, 1);
    assert.equal(merged.preservedAudioSlotCount, 1);
    assert.equal(merged.plan.slots.length, 2);
    assert.equal(merged.plan.slots[0].utterance.text, '[sigh] 新台词');
    assert.equal(merged.plan.slots[0].anchor.quote, '新定位');
    assert.equal(merged.plan.slots[0].audios[0].audioId, 'a1');
    assert.equal(merged.plan.slots[0].activeAudioId, 'a1');
    assert.equal(merged.plan.slots[1].slotId, 'v2');

    const appended = mergeVoicePlansAppendCore(merged.plan, sourcePlan, { defaultLang: 'ja' });
    assert.equal(appended.addedCount, 0);
    assert.equal(appended.skippedCount, 2);
});

test('voiceIndexCore 多引用采集、聊天增量替换、防误删与未关联识别', () => {
    const sharedPath = 'user/files/ccore_aud_v3_shared.mp3';
    const messages = [
        {
            ccore: {
                generators: {
                    voices: {
                        '0': {
                            swipes: {
                                '0': {
                                    slots: [{
                                        slotId: 'v1',
                                        utterance: { speakerRef: { name: '角色A' }, text: '正文台词' },
                                        audios: [{ audioId: 'a1', path: sharedPath, format: 'mp3', durationMs: 2100, provider: 'fish', createdAt: 10 }],
                                    }],
                                },
                            },
                        },
                    },
                    side_extra: {
                        '0': {
                            swipes: {
                                '0': {
                                    text: '番外',
                                    voices: {
                                        swipes: {
                                            '0': {
                                                slots: [{
                                                    slotId: 'v9',
                                                    utterance: { speakerRef: { name: '角色B' }, text: '番外台词' },
                                                    audios: [{ audioId: 'a9', path: sharedPath, format: 'mp3', durationMs: 2100, provider: 'gptsovits', createdAt: 20 }],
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

    const collected = collectChatCcoreVoices(messages, { charName: 'CardA', chatName: 'Chat1' });
    assert.equal(collected.length, 2);

    const idxDoc = createEmptyVoiceIndex();
    replaceChatRefsInVoiceIndex(idxDoc, { charName: 'CardA', chatName: 'Chat1' }, collected);
    assert.equal(idxDoc.items[sharedPath].refs.length, 2);

    // 模拟 fork 聊天追加第三条引用
    upsertAudioInVoiceIndex(idxDoc, { path: sharedPath, audioId: 'a1' }, { charName: 'CardA', chatName: 'Chat2', mesId: 0, slotId: 'v1', audioId: 'a1' });
    assert.equal(countOtherVoiceRefsInIndex(idxDoc, sharedPath, { charName: 'CardA', chatName: 'Chat1', mesId: 0, slotId: 'v1', audioId: 'a1', extraGenName: '' }), 2);

    // Chat1 扫描变空后，仍保留 Chat2 引用；Chat2 也清空后条目变为「未关联」而不被自动删除
    replaceChatRefsInVoiceIndex(idxDoc, { charName: 'CardA', chatName: 'Chat1' }, []);
    assert.equal(findOrphanVoiceEntries(idxDoc).length, 0);
    replaceChatRefsInVoiceIndex(idxDoc, { charName: 'CardA', chatName: 'Chat2' }, []);
    assert.equal(findOrphanVoiceEntries(idxDoc).length, 1);
});

test('extraVoiceBucketCore 番外多版本配音桶读写且保护正文与元信息', () => {
    const baseVer = { text: '番外正文', createdAt: 100, promptIds: ['p1'], images: { swipe_id: 0, swipes: {} } };
    const plan0 = { source: 'ai', slots: [{ slotId: 'v1', utterance: { text: '第一版' } }] };
    const plan1 = { source: 'ai', slots: [{ slotId: 'v1', utterance: { text: '第二版' } }] };

    const a0 = appendExtraVoicePlanOnVersion(baseVer, plan0);
    assert.equal(a0.planSwipeId, 0);
    assert.equal(a0.versionObj.text, '番外正文');
    assert.deepEqual(a0.versionObj.promptIds, ['p1']);
    assert.ok(a0.versionObj.images);

    const a1 = appendExtraVoicePlanOnVersion(a0.versionObj, plan1);
    assert.deepEqual(getExtraVoicePlanIdsFromVersion(a1.versionObj), [0, 1]);
    assert.equal(getActiveExtraVoicePlanFromVersion(a1.versionObj)?.planSwipeId, 1);

    const switched = setActiveExtraVoicePlanOnVersion(a1.versionObj, 0);
    assert.equal(getActiveExtraVoicePlanFromVersion(switched)?.plan.slots[0].utterance.text, '第一版');

    const overwritten = writeExtraVoicePlanOnVersion(switched, 0, { source: 'manual', slots: [{ slotId: 'v1', utterance: { text: '覆盖版' } }] });
    assert.equal(getActiveExtraVoicePlanFromVersion(overwritten)?.plan.slots[0].utterance.text, '覆盖版');

    const del1 = deleteExtraVoicePlanOnVersion(overwritten, 1);
    assert.equal(del1.deleted, true);
    const del0 = deleteExtraVoicePlanOnVersion(del1.versionObj, 0);
    assert.equal(del0.deleted, true);
    assert.equal('voices' in del0.versionObj, false);
    assert.equal(del0.versionObj.text, '番外正文');
});

test('gptSovitsPayload 标签剥离、情绪参考音频路由与请求构造', () => {
    const stripped = stripFishStyleTags('[nervous] <whisper>あ、あの…</whisper> <|speaker:0|> (sigh) 大丈夫。');
    assert.equal(stripped, 'あ、あの… 大丈夫。');

    const profile = {
        gptsovits: {
            defaultRef: { refAudioPath: 'refs/default.wav', promptText: 'def', promptLang: 'ja' },
            emotionRefs: {
                sad: { refAudioPath: 'refs/sad.wav', promptText: 'sad line', promptLang: 'ja' },
                empty_emo: { refAudioPath: '', promptText: '', promptLang: 'ja' },
            },
        },
    };
    const hitSad = resolveGptSovitsRefForEmotion(profile, 'SAD');
    assert.equal(hitSad?.refAudioPath, 'refs/sad.wav');
    assert.equal(hitSad?.matchedEmotion, 'sad');

    const fallbackDef = resolveGptSovitsRefForEmotion(profile, 'empty_emo');
    assert.equal(fallbackDef?.refAudioPath, 'refs/default.wav');
    assert.equal(fallbackDef?.matchedEmotion, 'default');

    const req = buildGptSovitsRequest({
        text: '[sigh] こんにちは。',
        lang: 'ja',
        refAudioPath: 'refs/sad.wav',
        promptText: 'sad line',
        promptLang: 'ja',
        textSplitMethod: 'cut5',
        mediaType: 'ogg',
        speedFactor: 0.95,
    });
    assert.equal(req.text, 'こんにちは。');
    assert.equal(req.text_lang, 'ja');
    assert.equal(req.ref_audio_path, 'refs/sad.wav');
    assert.equal(req.text_split_method, 'cut5');
    assert.equal(req.media_type, 'ogg');
    assert.equal(req.speed_factor, 0.95);
});

test('imageCharacterModel.imageEnabled 与 buildCharLibDirectory 过滤', () => {
    const chDefault = normalizeCharacterEntry({ id: 'c1', name: '角色一', fields: { gender: '1girl' } });
    const chDisabled = normalizeCharacterEntry({ id: 'c2', name: '角色二', imageEnabled: false, fields: { gender: '1boy' } });
    assert.equal(chDefault.imageEnabled, true);
    assert.equal(chDisabled.imageEnabled, false);

    const dir = buildCharLibDirectory([chDefault, chDisabled], []);
    assert.ok(dir.includes('name:角色一'));
    assert.equal(dir.includes('name:角色二'), false);
});

test('voiceProfileModel.enabled 控制 isVoiceProfileConfigured', () => {
    const vOn = normalizeVoiceEntry({ id: 'v1', name: '角色甲', fish: { referenceId: 'ref_123' } });
    const vOff = normalizeVoiceEntry({ id: 'v2', name: '角色乙', enabled: false, fish: { referenceId: 'ref_456' } });
    assert.equal(vOn.enabled, true);
    assert.equal(vOff.enabled, false);
    assert.equal(isVoiceProfileConfigured(vOn, 'fish'), true);
    assert.equal(isVoiceProfileConfigured(vOff, 'fish'), false);
});

test('voiceConfigTemplate cardTargetLanguages 规范化与优先级解析', () => {
    const cfg = normalizeVoiceConfig({
        prompt: {
            targetLanguage: 'zh',
            cardTargetLanguages: {
                card_a: 'ja',
                card_bad: 'fr',
                '': 'en',
            },
        },
    });
    assert.deepEqual(cfg.prompt.cardTargetLanguages, { card_a: 'ja' });
    assert.equal(resolveEffectiveVoiceTargetLanguage(cfg, 'card_a'), 'ja');
    assert.equal(resolveEffectiveVoiceTargetLanguage(cfg, 'card_b'), 'zh');
    assert.equal(resolveEffectiveVoiceTargetLanguage(cfg, ''), 'zh');
});

test('postActionCore append_linked 与 buildLinkedVoicePlanPairCore 双向共享语音组', () => {
    const pa = normalizePromptPostAction({ type: 'voice_plan_merge', writeMode: 'append_linked' });
    assert.equal(pa.type, 'voice_plan_merge');
    assert.equal(pa.writeMode, 'append_linked');

    const oldPlan = normalizeVoicePlan({
        source: 'ai',
        slots: [{
            slotId: 'v1',
            anchor: { quote: '旧句', para: 0, occurrence: 0, at: 'after' },
            utterance: { speakerRef: { voiceId: 'va', name: '角色A' }, text: '旧台词', lang: 'ja' },
            audios: [{ audioId: 'aud_1', path: 'user/files/ccore_aud_1.mp3', format: 'mp3', durationMs: 1000 }],
            activeAudioId: 'aud_1',
        }],
    });
    const newPlan = normalizeVoicePlan({
        source: 'ai',
        slots: [{
            slotId: 'v1',
            anchor: { quote: '新句', para: 0, occurrence: 0, at: 'after' },
            utterance: { speakerRef: { voiceId: 'va', name: '角色A' }, text: '[sigh] 新台词', lang: 'ja' },
        }],
    });

    const pair = buildLinkedVoicePlanPairCore(oldPlan, newPlan, { defaultLang: 'ja' });
    assert.ok(pair.linkGroupId.startsWith('vlg_'));
    assert.equal(pair.updatedTargetPlan.audioLinkGroupId, pair.linkGroupId);
    assert.equal(pair.linkedNewPlan.audioLinkGroupId, pair.linkGroupId);
    assert.equal(pair.inheritedAudioSlotCount, 1);
    assert.equal(pair.linkedNewPlan.slots[0].audios.length, 1);
    assert.equal(pair.linkedNewPlan.slots[0].activeAudioId, 'aud_1');
});

test('postActionCore image_slot_update 与 voice_slot_update 规范化', () => {
    assert.ok(POST_ACTION_TYPES.includes('image_slot_update'));
    assert.ok(POST_ACTION_TYPES.includes('voice_slot_update'));
    const ipa = normalizePromptPostAction({ type: 'image_slot_update' });
    const vpa = normalizePromptPostAction({ type: 'voice_slot_update' });
    assert.equal(ipa.type, 'image_slot_update');
    assert.equal(ipa.writeMode, 'overwrite');
    assert.equal(vpa.type, 'voice_slot_update');
    assert.equal(vpa.writeMode, 'overwrite');
});

test('voiceConfigTemplate 独立子入口默认提示词 ID 字段规范化', () => {
    const cfg = normalizeVoiceConfig({
        prompt: {
            planDefaultPromptId: 'p1',
            optimizeDefaultPromptId: 'p2',
            pronunciationDefaultPromptId: 'p3',
            slotEditDefaultPromptId: 'p4',
        },
    });
    assert.equal(cfg.prompt.planDefaultPromptId, 'p1');
    assert.equal(cfg.prompt.optimizeDefaultPromptId, 'p2');
    assert.equal(cfg.prompt.pronunciationDefaultPromptId, 'p3');
    assert.equal(cfg.prompt.slotEditDefaultPromptId, 'p4');
});

test('voicePlanPromptCore 单槽改写提示词构建与宏展开', () => {
    assert.equal(DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL, '修改配音槽位');
    const tpl = buildDefaultVoiceSlotEditPrompt();
    assert.ok(tpl.includes('{{ccore_voice::request}}'));
    assert.ok(tpl.includes('{{ccore_voice::slot}}'));
    const out = expandVoiceSlotEditPrompt(tpl, {
        userRequest: '语气更轻柔',
        currentSlotText: '<ccore_voice>\n[line|id:v1|pos:a|at:after|speaker:甲]\n你好\n</ccore_voice>',
        voiceLibText: '[voicelib|name:甲]',
        contextText: '上下文内容',
        targetLang: 'ja',
    });
    assert.ok(out.includes('语气更轻柔'));
    assert.ok(out.includes('lang:ja'));
    assert.equal(out.includes('{{ccore_voice::'), false);
});

test('imageOutfitModel.previewCharMap 与 collectOutfitTryOnAssets', () => {
    const o = normalizeOutfitEntry({
        id: 'o1',
        name: '学院制服',
        previewPath: 'user/files/p1.png',
        previewPaths: ['user/files/p1.png', 'user/files/p2.png'],
        previewCharMap: {
            'user/files/p1.png': 'c1',
            'user/files/missing.png': 'c2',
        },
    });
    assert.deepEqual(o.previewCharMap, { 'user/files/p1.png': 'c1' });
    setOutfitPreviewCharLink(o, 'user/files/p2.png', 'c1');
    assert.equal(o.previewCharMap['user/files/p2.png'], 'c1');
    setOutfitPreviewCharLink(o, 'user/files/p2.png', '');
    assert.equal(Object.prototype.hasOwnProperty.call(o.previewCharMap, 'user/files/p2.png'), false);

    const tryOnAssets = collectOutfitTryOnAssets(
        { outfits: [o] },
        { characters: [{ id: 'c1', name: '角色A', group: '分组一', avatarPath: 'user/files/av.png' }] },
    );
    assert.equal(tryOnAssets.length, 1);
    assert.equal(tryOnAssets[0].charId, 'c1');
    assert.equal(tryOnAssets[0].charName, '角色A');
    assert.equal(tryOnAssets[0].outfitName, '学院制服');
    assert.equal(tryOnAssets[0].path, 'user/files/p1.png');
});

test('paragraphAnchor 跳过 textarea / hidden / display:none 隐藏数据舱', () => {
    const makeEl = (tagName, { attrs = {}, style = {}, text = '', children = [] } = {}) => {
        const el = {
            nodeType: 1,
            tagName,
            textContent: text,
            style,
            childNodes: children,
            children,
            getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
            hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
            matches: () => false,
            ownerDocument: null,
        };
        return el;
    };
    const makeText = (value) => ({ nodeType: 3, nodeValue: value, textContent: value });
    const textarea = makeEl('TEXTAREA', { text: 'HIDDEN_DATA_CABIN_1' });
    const hiddenDiv = makeEl('DIV', { attrs: { hidden: '' }, children: [makeText('HIDDEN_DATA_CABIN_2')] });
    const dispNoneDiv = makeEl('DIV', { attrs: { style: 'display: none; color: red;' }, style: { display: 'none' }, children: [makeText('HIDDEN_DATA_CABIN_3')] });
    const visibleP = makeEl('P', { children: [makeText('可见正文内容。')] });
    const widget = makeEl('DIV', {
        attrs: { class: 'custom-widget' },
        children: [textarea, hiddenDiv, dispNoneDiv, makeEl('SPAN', { children: [makeText('自定义消息文字。')] })],
    });
    const root = makeEl('DIV', { children: [textarea, hiddenDiv, dispNoneDiv, visibleP, widget] });

    const paras = extractDomParagraphs(root);
    const joined = paras.map(p => p.text).join('\n');
    assert.ok(joined.includes('可见正文内容。'));
    assert.ok(joined.includes('自定义消息文字。'));
    assert.equal(joined.includes('HIDDEN_DATA_CABIN_1'), false);
    assert.equal(joined.includes('HIDDEN_DATA_CABIN_2'), false);
    assert.equal(joined.includes('HIDDEN_DATA_CABIN_3'), false);
});

test('voicePlanPromptCore 补充配音默认提示词与宏展开', () => {
    assert.equal(DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL, '补充配音');
    const tpl = buildDefaultSupplementVoicePlanPromptTemplate();
    assert.ok(tpl.includes('{{ccore_voice::plan}}'));
    assert.ok(tpl.includes('{{ccore_voice::voicelib}}'));
    assert.ok(tpl.includes('<ccore_voice>'));
    const out = expandVoicePlanPlaceholders(tpl, {
        currentPlanText: '<ccore_voice>\n[line|id:v1|pos:a|at:after|speaker:甲]\n第一句\n</ccore_voice>',
        voiceLibText: '[voicelib|name:甲]',
        targetLanguage: 'ja',
        includeNarration: false,
    });
    assert.ok(out.includes('第一句'));
    assert.ok(out.includes('[voicelib|name:甲]'));
    assert.ok(out.includes('lang:ja'));
    assert.equal(out.includes('{{ccore_voice::'), false);
});

test('characterAiPromptCore / outfitAiPromptCore 多角色多服装混用解析与旧格式兼容', () => {
    const charFields = [
        { id: 'hair', key: 'hair', label: '发色发型' },
        { id: 'eyes', key: 'eyes', label: '瞳色' },
        { id: 'body', key: 'body', label: '体型' },
    ];
    const multiXml = `
<ccore_character>
[char_meta|name:角色甲|aliases:甲]
[field|id:hair|mode:replace|tags:black hair, short hair]
[field|id:eyes|mode:replace|tags:brown eyes]
</ccore_character>
<ccore_character>
[char_meta|name:角色乙]
[field|id:hair|mode:replace|tags:silver hair, long hair]
</ccore_character>
<ccore_outfit>
[outfit_meta|name:制服A|aliases:校服A]
[field|id:upper|mode:replace|tags:white shirt, navy blazer]
[outfit_field|id:lower|mode:replace|tags:pleated skirt]
</ccore_outfit>
<ccore_outfit>
[outfit_meta|name:运动服B]
[field|id:upper|mode:replace|tags:track jacket]
</ccore_outfit>
`;
    const parsedFromChar = parseMixedCharacterAndOutfitAiOutput(multiXml, charFields, { defaultKind: 'character' });
    assert.equal(parsedFromChar.characters.length, 2);
    assert.equal(parsedFromChar.outfits.length, 2);
    assert.equal(parsedFromChar.characters[0].meta.name, '角色甲');
    assert.equal(parsedFromChar.characters[1].meta.name, '角色乙');
    assert.equal(parsedFromChar.outfits[0].meta.name, '制服A');
    assert.equal(parsedFromChar.outfits[0].fields.upper, 'white shirt, navy blazer');
    assert.equal(parsedFromChar.outfits[0].fields.lower, 'pleated skirt');
    assert.equal(parsedFromChar.outfits[1].meta.name, '运动服B');

    const parsedFromOutfit = parseMixedCharacterAndOutfitAiOutput(multiXml, charFields, { defaultKind: 'outfit' });
    assert.equal(parsedFromOutfit.characters.length, 2);
    assert.equal(parsedFromOutfit.outfits.length, 2);

    // 裸字段按 defaultKind 归类
    const bareOutfit = parseMixedCharacterAndOutfitAiOutput('[field|id:upper|mode:replace|tags:red coat]', charFields, { defaultKind: 'outfit' });
    assert.equal(bareOutfit.characters.length, 0);
    assert.equal(bareOutfit.outfits.length, 1);
    assert.equal(bareOutfit.outfits[0].fields.upper, 'red coat');

    // 旧版未包裹 [char_meta|...] + [outfit_field|...] 混写兼容
    const legacyRaw = `
[char_meta|name:旧角色]
[field|id:hair|mode:replace|tags:blue hair]
[outfit_field|id:upper|mode:replace|tags:white blouse]
`;
    const legacyParsed = parseMixedCharacterAndOutfitAiOutput(legacyRaw, charFields, { defaultKind: 'character' });
    assert.equal(legacyParsed.characters.length, 1);
    assert.equal(legacyParsed.outfits.length, 1);
    assert.equal(legacyParsed.characters[0].meta.name, '旧角色');
    assert.equal(legacyParsed.outfits[0].meta.name, '旧角色默认服装');
    assert.equal(legacyParsed.outfits[0].fields.upper, 'white blouse');

    // parseOutfitAiOutput 兼容 <ccore_outfit> 与 [outfit_field|...]
    const singleOutfit = parseOutfitAiOutput('<ccore_outfit>\n[outfit_meta|name:单套]\n[outfit_field|id:upper|mode:replace|tags:knit sweater]\n</ccore_outfit>');
    assert.equal(singleOutfit.meta.name, '单套');
    assert.equal(singleOutfit.fieldSuggestions.length, 1);
    assert.equal(singleOutfit.fieldSuggestions[0].fieldId, 'upper');
    assert.equal(singleOutfit.fieldSuggestions[0].tags, 'knit sweater');
});

test('findNonMarkdownWidgetContainer 不劫持外层 div 包裹的标准 <p> 与多条消息卡片', () => {
    const mk = (tagName, children = []) => {
        const node = {
            nodeType: 1,
            nodeName: tagName,
            tagName,
            parentNode: null,
            childNodes: children,
        };
        for (const ch of children) ch.parentNode = node;
        return node;
    };
    const p1 = mk('P');
    const p2 = mk('P');
    const bubble1 = mk('DIV');
    const card1 = mk('DIV', [bubble1]);
    const bubble2 = mk('DIV');
    const card2 = mk('DIV', [bubble2]);
    const storyWrap = mk('DIV', [p1, p2, card1, card2]);
    const mesText = mk('DIV', [storyWrap]);

    const targets = new Set([p1, p2, bubble1, bubble2]);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: p1 }, mesText, targets), null);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: p2 }, mesText, targets), null);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: null }, mesText, targets), null);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: bubble1 }, mesText, targets), card1);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: bubble2 }, mesText, targets), card2);

    // 即使没有标准 <p>，同一父容器内有多张卡片也应停在各自卡片层
    const cardA = mk('DIV', [mk('DIV')]);
    const cardB = mk('DIV', [mk('DIV')]);
    const chatWrap = mk('DIV', [cardA, cardB]);
    const root2 = mk('DIV', [chatWrap]);
    const targets2 = new Set([cardA.childNodes[0], cardB.childNodes[0]]);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: cardA.childNodes[0] }, root2, targets2), cardA);
    assert.equal(findNonMarkdownWidgetContainer({ blockEl: cardB.childNodes[0] }, root2, targets2), cardB);
});

test('characterAiPromptCore 角色与服装联合生成提示词与跨 Schema 宏展开', () => {
    assert.equal(DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL, '角色与服装联合生成');
    const tpl = buildDefaultCharOutfitComboPrompt();
    assert.ok(tpl.includes('{{ccore_image::char_schema}}'));
    assert.ok(tpl.includes('{{ccore_image::outfit_schema}}'));
    assert.ok(tpl.includes('<ccore_character>'));
    assert.ok(tpl.includes('<ccore_outfit>'));

    const fromChar = expandCharacterAiPrompt(tpl, {
        schemaText: '- id:hair',
        outfitSchemaText: '- id:upper',
        requestText: '双角色与两套制服',
    });
    assert.ok(fromChar.includes('- id:hair'));
    assert.ok(fromChar.includes('- id:upper'));
    assert.ok(fromChar.includes('双角色与两套制服'));
    assert.equal(fromChar.includes('{{ccore_image::'), false);

    const fromOutfit = expandOutfitAiPrompt(tpl, {
        schemaText: '- id:upper',
        charSchemaText: '- id:hair',
        requestText: '两套制服与角色',
    });
    assert.ok(fromOutfit.includes('- id:upper'));
    assert.ok(fromOutfit.includes('- id:hair'));
    assert.ok(fromOutfit.includes('两套制服与角色'));
    assert.equal(fromOutfit.includes('{{ccore_image::'), false);
});

test('sortVoiceSlotsByReadingOrder 按正文段落与同段偏移稳定排序', () => {
    const paragraphs = [
        { index: 0, text: '“第一句。”然后他又说：“第二句。”' },
        { index: 1, text: '第三句在这里。' },
        { index: 2, text: '“第四句。”' },
    ];
    const unorderedSlots = [
        { slotId: 'v4', anchor: { quote: '第四句', para: 2, at: 'inside' } },
        { slotId: 'v2', anchor: { quote: '第二句', para: 0, at: 'inside' } },
        { slotId: 'v3', anchor: { quote: '第三句', para: 1, at: 'inside' } },
        { slotId: 'v1', anchor: { quote: '第一句', para: 0, at: 'inside' } },
    ];
    const sorted = sortVoiceSlotsByReadingOrder(unorderedSlots, paragraphs);
    assert.deepEqual(sorted.map(s => s.slotId), ['v1', 'v2', 'v3', 'v4']);

    // 无段落时按 anchor.para 稳定兜底
    const fallbackSorted = sortVoiceSlotsByReadingOrder([
        { slotId: 'b', anchor: { para: 3 } },
        { slotId: 'a1', anchor: { para: 0 } },
        { slotId: 'a2', anchor: { para: 0 } },
    ], []);
    assert.deepEqual(fallbackSorted.map(s => s.slotId), ['a1', 'a2', 'b']);
});

test('mergeVoicePlansAppendCore preserveSourceAudios 手动合并保留源语音', () => {
    const targetPlan = {
        slots: [
            {
                slotId: 'v1',
                anchor: { quote: '你好', para: 0, at: 'after' },
                utterance: { speakerRef: { name: '甲' }, text: '你好', lang: 'zh' },
                audios: [{ audioId: 'a1', path: 'user/files/ccore_aud_a1.mp3', format: 'mp3' }],
                activeAudioId: 'a1',
            },
        ],
    };
    const sourcePlan = {
        slots: [
            // 重复槽位应跳过
            {
                slotId: 'v1',
                anchor: { quote: '你好', para: 0, at: 'after' },
                utterance: { speakerRef: { name: '甲' }, text: '你好', lang: 'zh' },
                audios: [{ audioId: 'a_dup', path: 'user/files/ccore_aud_dup.mp3', format: 'mp3' }],
                activeAudioId: 'a_dup',
            },
            // 不同内容但 slotId 冲突 → 自动重编为 v2，并保留源语音
            {
                slotId: 'v1',
                anchor: { quote: '再见', para: 1, at: 'after' },
                utterance: { speakerRef: { name: '乙' }, text: '再见', lang: 'zh' },
                audios: [{ audioId: 'a2', path: 'user/files/ccore_aud_a2.mp3', format: 'mp3' }],
                activeAudioId: 'a2',
            },
        ],
    };
    const resKeep = mergeVoicePlansAppendCore(targetPlan, sourcePlan, { defaultLang: 'zh', preserveSourceAudios: true });
    assert.equal(resKeep.addedCount, 1);
    assert.equal(resKeep.skippedCount, 1);
    assert.equal(resKeep.plan.slots.length, 2);
    assert.equal(resKeep.plan.slots[1].slotId, 'v2');
    assert.equal(resKeep.plan.slots[1].audios.length, 1);
    assert.equal(resKeep.plan.slots[1].activeAudioId, 'a2');

    // 默认 preserveSourceAudios=false 仍清空源音频（保持后置动作语义不变）
    const resDrop = mergeVoicePlansAppendCore(targetPlan, sourcePlan, { defaultLang: 'zh' });
    assert.equal(resDrop.plan.slots[1].audios.length, 0);
    assert.equal(resDrop.plan.slots[1].activeAudioId, '');
});

test('音频记录与音声索引支持 referenceId / model / voiceId 持久化、防覆盖与批量手动补录', () => {
    // 1. normalizeAudioRecord 保留非空元数据、省略空值
    const recFull = normalizeAudioRecord({
        audioId: 'a_meta',
        path: 'user/files/ccore_aud_meta.mp3',
        format: 'mp3',
        durationMs: 1200,
        referenceId: '  ref_abc123  ',
        model: '  s3-pro-free  ',
        voiceId: '  vp_01  ',
    });
    assert.equal(recFull.referenceId, 'ref_abc123');
    assert.equal(recFull.model, 's3-pro-free');
    assert.equal(recFull.voiceId, 'vp_01');

    const recMin = normalizeAudioRecord({
        audioId: 'a_min',
        path: 'user/files/ccore_aud_min.mp3',
        referenceId: '   ',
        model: '',
        voiceId: '',
    });
    assert.equal('referenceId' in recMin, false);
    assert.equal('model' in recMin, false);
    assert.equal('voiceId' in recMin, false);

    // 2. collectChatCcoreVoices 提取 referenceId / model / voiceId
    const messages = [{
        ccore: {
            generators: {
                voices: {
                    0: {
                        swipe_id: 0,
                        swipes: {
                            0: {
                                slots: [{
                                    slotId: 'v1',
                                    utterance: { speakerRef: { name: '角色A' }, text: '测试台词' },
                                    audios: [{
                                        audioId: 'a_meta',
                                        path: 'user/files/ccore_aud_meta.mp3',
                                        format: 'mp3',
                                        referenceId: 'ref_from_chat',
                                        model: 's3-pro-free',
                                        voiceId: 'vp_01',
                                    }],
                                }],
                            },
                        },
                    },
                },
            },
        },
    }];
    const collected = collectChatCcoreVoices(messages, { charName: 'CardA', chatName: 'Chat1' });
    assert.equal(collected.length, 1);
    assert.equal(collected[0].referenceId, 'ref_from_chat');
    assert.equal(collected[0].model, 's3-pro-free');
    assert.equal(collected[0].voiceId, 'vp_01');

    // 3. replaceChatRefsInVoiceIndex 重扫旧聊天（无 referenceId）时不抹除已手动补录值
    const doc = createEmptyVoiceIndex();
    upsertAudioInVoiceIndex(doc, {
        path: 'user/files/ccore_aud_old.mp3',
        audioId: 'a_old',
        referenceId: 'ref_manual',
        model: 's2-pro',
    }, { charName: 'CardA', chatName: 'Chat1', mesId: 0, slotId: 'v1', audioId: 'a_old' });

    const oldMessages = [{
        ccore: {
            generators: {
                voices: {
                    0: {
                        swipe_id: 0,
                        swipes: {
                            0: {
                                slots: [{
                                    slotId: 'v1',
                                    utterance: { speakerRef: { name: '角色A' }, text: '旧台词' },
                                    audios: [{ audioId: 'a_old', path: 'user/files/ccore_aud_old.mp3', format: 'mp3' }],
                                }],
                            },
                        },
                    },
                },
            },
        },
    }];
    replaceChatRefsInVoiceIndex(doc, { charName: 'CardA', chatName: 'Chat1' }, collectChatCcoreVoices(oldMessages, { charName: 'CardA', chatName: 'Chat1' }));
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].referenceId, 'ref_manual');
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].model, 's2-pro');

    // 4. batchUpdateVoiceIndexMetadata 批量更新与 overwrite=false 保护
    const r1 = batchUpdateVoiceIndexMetadata(
        doc,
        ['user/files/ccore_aud_old.mp3', 'user/files/not_exist.mp3'],
        { referenceId: 'ref_new', model: 's3-pro-free', overwrite: false },
    );
    assert.deepEqual(r1, { updated: 0, matched: 1 });
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].referenceId, 'ref_manual');

    const r2 = batchUpdateVoiceIndexMetadata(
        doc,
        ['user/files/ccore_aud_old.mp3'],
        { referenceId: 'ref_override', model: 's3-pro-free', voiceId: 'vp_9', overwrite: true },
    );
    assert.deepEqual(r2, { updated: 1, matched: 1 });
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].referenceId, 'ref_override');
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].model, 's3-pro-free');
    assert.equal(doc.items['user/files/ccore_aud_old.mp3'].voiceId, 'vp_9');
});

console.log(`\n完成：共 ${passed} 项通过，${failed} 项失败`);
if (failed > 0) process.exit(1);
