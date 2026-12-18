// M3 回归验证：imageCharacterModel / characterResolverCore / imagePlanPromptCore / imagePlanParser / promptAssemblerCore / buildNaiDirectPayload
// 运行：node scripts/verify_image_m3.mjs

import {
    DEFAULT_CHARACTER_FIELDS,
    createDefaultFields,
    createEmptyImageCharacterStore,
    normalizeFieldsList,
    normalizeCharacterEntry,
    normalizeBindings,
    normalizeImageCharacterStore,
    mergeDefaultFieldsInto,
    resolveActiveCharacterIds,
    getActiveCharactersFromStore,
    listCharacterGroups,
    remapCardBindingInBindings,
    deleteCardBindingInBindings,
    inspectBindingsAgainstCards,
} from '../src/services/image/imageCharacterModel.js';
import {
    matchFieldWhen,
    getEffectiveFieldDefault,
    findCharacterInStore,
    computeCharacterFieldStates,
    toggleFieldInCharRef,
    buildCharLibEntry,
    buildCharLibDirectory,
    resolveCharacterEntryCore,
} from '../src/services/image/characterResolverCore.js';
import {
    buildDefaultImagePlanPrompt,
    resolveImagePlanningPromptCore,
} from '../src/services/image/imagePlanPromptCore.js';
import {
    parseImagePlanText,
    serializeImagePlanToTags,
} from '../src/services/image/imagePlanParser.js';
import { normalizeSlot } from '../src/services/image/imagePlanModel.js';
import { assembleSlotPromptCore } from '../src/services/image/promptAssemblerCore.js';
import { buildNaiDirectPayload } from '../src/services/image/naiPayload.js';
import { computePipelineVisibleFloorWindow } from '../src/services/image/imagePipelineWindowCore.js';
import { normalizeImageConfig } from '../src/config/imageConfigTemplate.js';

let failures = 0;
function assert(cond, msg) {
    if (cond) {
        console.log('✅ PASS:', msg);
    } else {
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
// 1. 17 个默认字段与数据模型归一化（含 nsfw_back_upper、分组、v1→v2 迁移）
// ============================================================
const defaultFields = createDefaultFields();
assert(defaultFields.length === 17, 'DEFAULT_CHARACTER_FIELDS 包含全部 17 个默认字段');
assert(
    defaultFields.map(f => f.key).join(',') === 'canon,gender,hair,body,eyes,face_marks,body_marks,back_detail,eyewear,accessories,outfit_upper,outfit_lower,nsfw_upper,nsfw_back_upper,nsfw_lower,nsfw_back_lower,uc',
    '17 个默认字段 key 与顺序已使用 canon 且包含 nsfw_back_upper（上身细节·背）',
);
assert(
    defaultFields.find(f => f.id === 'uc')?.role === 'negative'
    && defaultFields.find(f => f.id === 'nsfw_back_upper')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'nsfw_back_upper')?.when?.upper?.join(',') === 'nsfw'
    && defaultFields.find(f => f.id === 'nsfw_lower')?.when?.view?.join(',') === 'front'
    && defaultFields.find(f => f.id === 'nsfw_back_lower')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'eyewear')?.default === 'off',
    '默认字段 role / when / default 配置准确',
);

const normFields = normalizeFieldsList([
    { id: 'f1', key: 'Hair', label: '发型', order: 2 },
    { id: 'f2', key: 'hair', label: '发型2', order: 1 },
]);
assert(
    normFields[0].id === 'f2' && normFields[0].key === 'hair' && normFields[1].key === 'hair_2',
    'normalizeFieldsList 按 order 排序并自动去重唯一 key',
);

const customPreserved = mergeDefaultFieldsInto([
    { id: 'eyewear', key: 'glasses_custom', label: '修改过的眼镜', group: 'accessory', role: 'positive', default: 'on' },
    { id: 'wing_style', key: 'wings', label: '翅膀', group: 'detail', role: 'positive', default: 'on', when: { view: ['back'] } },
]);
assert(
    customPreserved.length === 18
    && customPreserved.find(f => f.id === 'eyewear')?.default === 'off'
    && customPreserved.some(f => f.id === 'wing_style' && f.key === 'wings'),
    'mergeDefaultFieldsInto 恢复默认 17 项同时保留新增自定义字段',
);

// 旧 schemaVersion=1 自动补齐 nsfw_back_upper（保留自定义字段）
const legacyV1Upgraded = normalizeImageCharacterStore({
    schemaVersion: 1,
    fields: [
        { id: 'nsfw_upper', key: 'nsfw_upper', label: '上身细节（正）', group: 'detail', role: 'positive', default: 'on', when: { view: ['front', 'side'], upper: ['nsfw'], lower: [] }, order: 1 },
        { id: 'nsfw_lower', key: 'nsfw_lower', label: '下身细节（正）', group: 'detail', role: 'positive', default: 'on', when: { view: ['front'], upper: [], lower: ['nsfw'] }, order: 2 },
        { id: 'custom_wing', key: 'wings', label: '翅膀', group: 'detail', role: 'positive', default: 'on', when: { view: ['back'] }, order: 3 },
    ],
    characters: [{ id: 'c1', name: '测试角色', group: '  现代组  ', fields: { custom_wing: 'white wings' } }],
});
assert(
    legacyV1Upgraded.schemaVersion === 2
    && legacyV1Upgraded.fields.length === 4
    && legacyV1Upgraded.fields[1].id === 'nsfw_back_upper'
    && legacyV1Upgraded.fields[3].id === 'custom_wing'
    && legacyV1Upgraded.characters[0].group === '现代组'
    && legacyV1Upgraded.characters[0].fields.custom_wing === 'white wings',
    '旧 schemaVersion=1 文档自动无损插入 nsfw_back_upper 并保留自定义字段与分组',
);

// 保留 chatOverrides 的显式空数组 []，清理悬挂 charId
const storeDoc = normalizeImageCharacterStore({
    fields: DEFAULT_CHARACTER_FIELDS,
    characters: [
        {
            id: 'char_a',
            name: '角色A',
            group: '现代组',
            aliases: ['小A', '角色A', 'XiaoA'],
            avatarPath: '/user/images/ccore_images/avatar_a.jpg',
            fields: {
                gender: '1girl',
                hair: 'short silver hair',
                eyes: 'blue eyes',
                back_detail: 'twin braids at back',
                eyewear: 'red-framed glasses',
                outfit_upper: 'white shirt',
                outfit_lower: 'pleated skirt',
                nsfw_upper: 'bare breasts',
                nsfw_back_upper: 'bare back, shoulder blades',
                nsfw_lower: 'front lower nsfw',
                nsfw_back_lower: 'back lower nsfw',
                uc: 'long hair',
                empty_ignored: '   ',
            },
            defaultOverrides: {
                eyewear: 'on',
                invalid_val: 'maybe',
            },
        },
        {
            id: 'char_b',
            name: '角色B',
            aliases: ['阿B'],
            fields: {
                canon: 'original',
                gender: '1boy',
                hair: 'short black hair',
                eyes: 'amber eyes',
                outfit_upper: 'black coat',
            },
        },
    ],
    bindings: {
        cardDefaults: {
            'card_a.png': ['char_a', 'char_b', 'deleted_char'],
        },
        chatOverrides: {
            'card_a.png::chat_empty': [],
            'card_a.png::chat_b_only': ['char_b', 'deleted_char'],
        },
    },
});

assert(storeDoc.characters[0].aliases.length === 2 && !storeDoc.characters[0].aliases.includes('角色A'), 'normalizeCharacterEntry 去重并剔除与 name 同名的别称');
assert(storeDoc.characters[0].group === '现代组' && storeDoc.characters[1].group === '' && listCharacterGroups(storeDoc.characters).join(',') === '现代组', 'listCharacterGroups 提取非空角色分组');
assert(storeDoc.characters[0].avatarPath === 'user/images/ccore_images/avatar_a.jpg', 'normalizeCharacterEntry 规范化头像路径');
assert(!('empty_ignored' in storeDoc.characters[0].fields), 'normalizeCharacterEntry 忽略空白字段值');
assertDeepEqual(storeDoc.bindings.cardDefaults['card_a.png'], ['char_a', 'char_b'], 'normalizeBindings 清理 cardDefaults 中已删除角色');
assertDeepEqual(storeDoc.bindings.chatOverrides['card_a.png::chat_empty'], [], 'normalizeBindings 保留 chatOverrides 显式空数组 []');

// ============================================================
// 2. 角色卡与聊天激活优先级（chatOverrides > cardDefaults > none）
// ============================================================
const activeFromCard = getActiveCharactersFromStore(storeDoc, { cardKey: 'card_a.png', chatId: 'card_a.png::chat_normal' });
assert(activeFromCard.source === 'card' && activeFromCard.charIds.join(',') === 'char_a,char_b', '未设置聊天覆盖时继承角色卡默认激活');

const activeFromOverride = getActiveCharactersFromStore(storeDoc, { cardKey: 'card_a.png', chatId: 'card_a.png::chat_b_only' });
assert(activeFromOverride.source === 'chat' && activeFromOverride.charIds.join(',') === 'char_b', '聊天覆盖优先于角色卡默认');

const activeFromEmptyOverride = resolveActiveCharacterIds(storeDoc, { cardKey: 'card_a.png', chatId: 'card_a.png::chat_empty' });
assert(activeFromEmptyOverride.source === 'chat' && activeFromEmptyOverride.charIds.length === 0, '显式空数组 [] 聊天覆盖可屏蔽角色卡默认角色');

const activeNone = resolveActiveCharacterIds(storeDoc, { cardKey: 'unknown.png', chatId: '' });
assert(activeNone.source === 'none' && activeNone.charIds.length === 0, '无绑定时返回 none 与空数组');

// ============================================================
// 3. 查找优先级（charId > name > alias）与三维度 when / add / drop
// ============================================================
const charA = storeDoc.characters[0];
assert(findCharacterInStore(storeDoc, { charId: 'char_a', name: '改名后名称' })?.id === 'char_a', 'findCharacterInStore 优先按稳定 charId 命中（改名不失联）');
assert(findCharacterInStore(storeDoc, 'xiaoa')?.id === 'char_a', 'findCharacterInStore 支持忽略大小写按别称命中');

// 3.1 正面日常：eyewear 因 defaultOverrides='on' 生效；outfit_upper/outfit_lower 因 default='off' 不生效；back_detail / nsfw_* 不生效
const resFrontSfw = resolveCharacterEntryCore({
    ref: { charId: 'char_a', name: '角色A', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    pos: 'C3',
    tags: 'smiling, standing',
    uc: 'fused bodies',
}, storeDoc);
assert(
    resFrontSfw.prompt === '1girl, short silver hair, blue eyes, red-framed glasses, smiling, standing'
    && resFrontSfw.uc === 'long hair, fused bodies',
    '正面日常：命中 gender/hair/eyes + defaultOverrides(eyewear=on) + 本幕 tags，uc 自动合并',
);

// 3.2 侧面隐私（upper=nsfw, lower=nsfw）：nsfw_upper 命中，nsfw_lower 仅正面不命中，eyewear 命中
const resSideNsfw = resolveCharacterEntryCore({
    ref: { charId: 'char_a', name: '角色A', view: 'side', upper: 'nsfw', lower: 'nsfw', add: [], drop: [] },
    pos: 'B3',
    tags: 'looking away',
    uc: '',
}, storeDoc);
assert(
    resSideNsfw.prompt.includes('blue eyes')
    && resSideNsfw.prompt.includes('bare breasts')
    && !resSideNsfw.prompt.includes('bare back')
    && !resSideNsfw.prompt.includes('front lower nsfw')
    && !resSideNsfw.prompt.includes('back lower nsfw'),
    '侧面双隐私：nsfw_upper 命中、nsfw_lower（仅正面）与 nsfw_back_upper（仅背面）自动跳过',
);

// 3.3 背面双隐私（view=back, upper=nsfw, lower=nsfw）：eyes/eyewear/nsfw_upper 自动跳过，back_detail/nsfw_back_upper/nsfw_back_lower 命中
const resBackNsfw = resolveCharacterEntryCore({
    ref: { charId: 'char_a', name: '角色A', view: 'back', upper: 'nsfw', lower: 'nsfw', add: [], drop: [] },
    pos: 'D3',
    tags: 'looking back',
    uc: '',
}, storeDoc);
assert(
    !resBackNsfw.prompt.includes('blue eyes')
    && !resBackNsfw.prompt.includes('red-framed glasses')
    && !resBackNsfw.prompt.includes('bare breasts')
    && resBackNsfw.prompt.includes('twin braids at back')
    && resBackNsfw.prompt.includes('bare back, shoulder blades')
    && resBackNsfw.prompt.includes('back lower nsfw'),
    '背面双隐私：eyes/eyewear/nsfw_upper 自动跳过，back_detail 与 nsfw_back_upper / nsfw_back_lower 自动命中',
);

// 3.4 3 步优先级：add 突破 default:off 与 when，drop 覆盖 baseline 与 add
const resAddDrop = resolveCharacterEntryCore({
    ref: {
        charId: 'char_a',
        name: '角色A',
        view: 'front',
        upper: 'sfw',
        lower: 'sfw',
        add: ['outfit_upper', 'back_detail'],
        drop: ['eyes', 'back_detail'],
    },
    pos: 'C3',
    tags: 'sitting',
    uc: '',
}, storeDoc);
assert(
    resAddDrop.prompt.includes('white shirt')
    && !resAddDrop.prompt.includes('blue eyes')
    && !resAddDrop.prompt.includes('twin braids at back'),
    '3 步优先级：add 启用 outfit_upper，drop 最高优先级排除 eyes 与同在 add 中的 back_detail',
);

// 3.5 toggleFieldInCharRef 芯片往返切换
const outfitUpperField = storeDoc.fields.find(f => f.id === 'outfit_upper');
const eyesField = storeDoc.fields.find(f => f.id === 'eyes');
let refDraft = { charId: 'char_a', name: '角色A', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] };
refDraft = toggleFieldInCharRef(refDraft, outfitUpperField, charA, storeDoc.fields, true);
assertDeepEqual(refDraft.add, ['outfit_upper'], 'toggleFieldInCharRef 开启默认关字段自动写入 add');
refDraft = toggleFieldInCharRef(refDraft, outfitUpperField, charA, storeDoc.fields, false);
assertDeepEqual(refDraft.add, [], 'toggleFieldInCharRef 切回基线关闭态自动清空冗余 add');
refDraft = toggleFieldInCharRef(refDraft, eyesField, charA, storeDoc.fields, false);
assertDeepEqual(refDraft.drop, ['eyes'], 'toggleFieldInCharRef 关闭基线启用字段自动写入 drop');
refDraft = toggleFieldInCharRef(refDraft, eyesField, charA, storeDoc.fields, true);
assertDeepEqual(refDraft.drop, [], 'toggleFieldInCharRef 恢复基线启用态自动清空冗余 drop');

// 3.6 未命中角色库时优雅降级并带 warning
const resMissing = resolveCharacterEntryCore({
    ref: { charId: 'missing_id', name: '路人甲', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    pos: 'A3',
    tags: '1boy, black coat',
    uc: 'blurry',
}, storeDoc);
assert(
    resMissing.missing === true
    && resMissing.warning.includes('路人甲')
    && resMissing.prompt === '1boy, black coat'
    && resMissing.uc === 'blurry',
    '失联角色优雅回退本幕 tags/uc 并附带 warning',
);

// ============================================================
// 4. [charlib|...] 目录生成与规划提示词注入
// ============================================================
const dirEntryA = buildCharLibEntry(charA, storeDoc.fields);
assert(
    dirEntryA === '[charlib|name:角色A|alias:小A,XiaoA|on:gender,hair,eyes,eyewear,uc|off:back_detail,outfit_upper,outfit_lower,nsfw_upper,nsfw_back_upper,nsfw_lower,nsfw_back_lower]',
    'buildCharLibEntry 生成极简 [charlib|...] 目录（仅非空字段且反映 defaultOverrides）',
);

const dirText = buildCharLibDirectory(activeFromCard.characters, storeDoc.fields);
assert(dirText.split('\n').length === 2 && dirText.includes('[charlib|name:角色B|alias:阿B|on:canon,gender,hair,eyes|off:outfit_upper]'), 'buildCharLibDirectory 汇总全部激活角色');

const defaultWithoutCharLib = buildDefaultImagePlanPrompt({ maxSlots: 3, defaultSize: '832x1216' });
assert(!defaultWithoutCharLib.includes('{{ccore_image_charlib}}'), '无激活角色时默认规划提示词不附加角色库占位符（向后兼容 M2）');

const planPromptWithLib = resolveImagePlanningPromptCore({
    maxSlots: 3,
    defaultSize: '832x1216',
    charLibText: dirText,
});
assert(
    planPromptWithLib.prompt.includes('[charlib|name:角色A')
    && planPromptWithLib.prompt.includes('可用角色库目录')
    && !planPromptWithLib.prompt.includes('{{ccore_image_charlib}}'),
    'resolveImagePlanningPromptCore 自动注入并展开 {{ccore_image_charlib}}',
);

// ============================================================
// 5. 解析器回填 charId + 装配器 + NAI V4+ 载荷端到端串联
// ============================================================
const parsedWithCharLib = parseImagePlanText(`
<image>
[scene|pos:她推开木门|at:after|size:832x1216|tags:1boy, 1girl, ruins, sunlight]
[char|ref:XiaoA|view:front|upper:sfw|lower:sfw|add:outfit_upper|drop:eyes|at:B3|tags:smiling|uc:extra fingers]
[char|ref:未知路人|at:D3|tags:1boy, cloak]
</image>
`, {
    messageText: '她推开木门。',
    resolveCharacterRef: (name) => {
        const hit = findCharacterInStore(storeDoc, name);
        return hit ? { charId: hit.id, name: hit.name, missing: false } : { charId: '', name, missing: true };
    },
});

assert(
    parsedWithCharLib.slots.length === 1
    && parsedWithCharLib.slots[0].prompt.characters[0].ref?.charId === 'char_a'
    && parsedWithCharLib.slots[0].prompt.characters[0].ref?.name === '角色A'
    && parsedWithCharLib.warnings.some(w => w.includes('未知路人')),
    'parseImagePlanText 通过 alias 解析并回填稳定 charId 与规范 name，未命中产生 warning',
);

const assembled = assembleSlotPromptCore(normalizeSlot(parsedWithCharLib.slots[0]), {
    imageConfig: { nai: { defaultSize: '832x1216' } },
    characterResolverFn: (ch) => resolveCharacterEntryCore(ch, storeDoc),
});
assert(
    assembled.request.characters[0].prompt === '1girl, short silver hair, red-framed glasses, white shirt, smiling'
    && assembled.request.characters[0].uc === 'long hair, extra fingers'
    && assembled.preview.characters[1].missing === true
    && assembled.preview.characters[1].warning.includes('未知路人'),
    'assembleSlotPromptCore 串联 M3 角色装配并透传失联 warning 到预览',
);

const naiPayload = buildNaiDirectPayload({
    ...assembled.request,
    model: 'nai-diffusion-4-5-full',
});
assert(
    naiPayload.parameters.v4_prompt.caption.char_captions.length === 2
    && naiPayload.parameters.v4_prompt.caption.char_captions[0].char_caption.includes('red-framed glasses')
    && naiPayload.parameters.v4_negative_prompt.caption.char_captions[0].char_caption === 'long hair, extra fingers',
    'buildNaiDirectPayload V4+ 正确接收 M3 展开的 char_caption 与 char UC',
);

const roundTrip = serializeImagePlanToTags({ slots: parsedWithCharLib.slots });
assert(roundTrip.includes('[char|ref:角色A|add:outfit_upper|drop:eyes|at:B3|tags:smiling|uc:extra fingers]'), 'serializeImagePlanToTags 保留规范名称与 add/drop');

// ============================================================
// 6. 角色卡改名悬空检测与绑定重映射 / 清理
// ============================================================
const inspectedBindings = inspectBindingsAgainstCards(storeDoc.bindings, [
    { cardKey: 'card_new.png', label: '新角色卡', isGroup: false },
]);
assert(
    inspectedBindings.length === 1
    && inspectedBindings[0].cardKey === 'card_a.png'
    && inspectedBindings[0].exists === false
    && inspectedBindings[0].chatOverrideCount === 2,
    'inspectBindingsAgainstCards 识别旧角色卡悬空绑定及关联聊天覆盖数',
);

const remapped = remapCardBindingInBindings(
    {
        cardDefaults: {
            'old.png': ['char_a', 'char_b'],
            'new.png': ['char_b'],
        },
        chatOverrides: {
            'old.png::chat1': ['char_a'],
            'old.png::chat2': [],
            'new.png::chat1': ['char_b'],
        },
    },
    'old.png',
    'new.png',
    { merge: true },
);
assert(
    remapped.movedCardDefault === true
    && remapped.movedChatOverrides === 2
    && !remapped.bindings.cardDefaults['old.png']
    && remapped.bindings.cardDefaults['new.png'].join(',') === 'char_b,char_a'
    && remapped.bindings.chatOverrides['new.png::chat1'].join(',') === 'char_b,char_a'
    && Array.isArray(remapped.bindings.chatOverrides['new.png::chat2'])
    && remapped.bindings.chatOverrides['new.png::chat2'].length === 0
    && !remapped.bindings.chatOverrides['old.png::chat1'],
    'remapCardBindingInBindings 同步迁移并合并 cardDefaults 与全部 chatOverrides（保留显式 []）',
);

const deletedBinding = deleteCardBindingInBindings(remapped.bindings, 'new.png');
assert(
    deletedBinding.removedCardDefault === true
    && deletedBinding.removedChatOverrides === 2
    && Object.keys(deletedBinding.bindings.cardDefaults).length === 0
    && Object.keys(deletedBinding.bindings.chatOverrides).length === 0,
    'deleteCardBindingInBindings 彻底清理角色卡默认与聊天覆盖',
);

// ============================================================
// 7. Pipeline 楼层裁剪窗口 & 新配置规范化（M3 后续优化）
// ============================================================
const mockChat = [
    { is_user: true, is_system: false, mes: 'user 0' },
    { is_user: false, is_system: true, mes: 'hidden 1' },
    { is_user: false, is_system: false, mes: 'ai 2' },
    { is_user: true, is_system: false, mes: 'user 3' },
    { is_user: false, is_system: false, mes: 'ai 4' },
    { is_user: true, is_system: false, mes: 'user 5' },
];

const winUnbounded = computePipelineVisibleFloorWindow(mockChat, 4, 0);
assert(winUnbounded.bounded === false, 'recentFloors=0 不限制楼层窗口');

const winSingleAi = computePipelineVisibleFloorWindow(mockChat, 4, 1);
assert(
    winSingleAi.bounded === true
    && winSingleAi.keepIndices.join(',') === '4'
    && winSingleAi.hideBeforeIndices.join(',') === '0,1,2,3'
    && winSingleAi.hideAfterStart === 5
    && winSingleAi.forceFallbackPush === true,
    'recentFloors=1 选中中间 AI 楼层：只保留当前层、不泄露第5层且 forceFallbackPush=true',
);

const winTwoFloorsSkipHidden = computePipelineVisibleFloorWindow(mockChat, 2, 2);
assert(
    winTwoFloorsSkipHidden.bounded === true
    && winTwoFloorsSkipHidden.keepIndices.join(',') === '0,2'
    && winTwoFloorsSkipHidden.hideBeforeIndices.join(',') === '1'
    && winTwoFloorsSkipHidden.hideAfterStart === 3,
    'recentFloors=2 自动跳过已隐藏楼层(1)并回溯保留上一可见楼层(0)',
);

const winUserTarget = computePipelineVisibleFloorWindow(mockChat, 5, 2);
assert(
    winUserTarget.bounded === true
    && winUserTarget.keepIndices.join(',') === '4,5'
    && winUserTarget.hideBeforeIndices.join(',') === '0,1,2,3'
    && winUserTarget.hideAfterStart === 6
    && winUserTarget.forceFallbackPush === false,
    'recentFloors=2 选中末尾 User 楼层：保留 [4,5]，forceFallbackPush=false',
);

const normOptCfg = normalizeImageConfig({
    prompt: {
        promptGroupIds: ['pg_1', 'pg_1', '  pg_2  '],
        defaultGroupSeeded: true,
        recentFloors: 99,
        moduleFilterMode: 'selected',
        selectedModules: ['state', 'state', ''],
        suppressModulePrompt: false,
    },
    async: {
        followGlobal: false,
        presetName: 'CustomPreset',
        useIndependentApi: true,
        customApi: { apiurl: ' https://api.test/v1 ', source: 'claude', temperature: 5, max_tokens: 4096 },
        showDebug: false,
        askPromptBeforeGenerate: true,
    },
});
assert(
    normOptCfg.prompt.promptGroupIds.join(',') === 'pg_1,pg_2'
    && normOptCfg.prompt.defaultGroupSeeded === true
    && normOptCfg.prompt.recentFloors === 20
    && normOptCfg.prompt.moduleFilterMode === 'selected'
    && normOptCfg.prompt.selectedModules.join(',') === 'state'
    && normOptCfg.prompt.suppressModulePrompt === false
    && normOptCfg.async.followGlobal === false
    && normOptCfg.async.presetName === 'CustomPreset'
    && normOptCfg.async.customApi.source === 'claude'
    && normOptCfg.async.customApi.temperature === 2,
    'normalizeImageConfig 正确归一化提示词组、楼层窗口、模块过滤与独立异步配置',
);

if (failures > 0) {
    console.error(`\n❌ 总计失败: ${failures}`);
    process.exit(1);
}
console.log('\n🎉 M3 全部验证通过！');
