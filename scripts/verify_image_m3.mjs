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
    wouldCreateInheritanceCycle,
    resolveEffectiveCharacter,
    findOrphanAvatarPaths,
} from '../src/services/image/imageCharacterModel.js';
import {
    extractChatu8Characters,
    planChatu8CharacterImport,
} from '../src/services/image/chatu8CharacterImporterCore.js';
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
// 1. 21 个默认字段与数据模型归一化（v6 移除 outfit_upper/outfit_lower，v7 新增 bangs）
// ============================================================
const defaultFields = createDefaultFields();
assert(defaultFields.length === 21, 'DEFAULT_CHARACTER_FIELDS 包含全部 21 个默认字段');
assert(
    defaultFields.map(f => f.key).join(',') === 'canon,gender,hair,bangs,body,eyes,face_marks,head_back,body_marks,back_detail,eyewear,accessories,sfw_upper,sfw_back_upper,sfw_lower,sfw_back_lower,nsfw_upper,nsfw_back_upper,nsfw_lower,nsfw_back_lower,uc',
    '21 个默认字段 key 与顺序已包含 canon、bangs、head_back、sfw_* 与 nsfw_*',
);
assert(
    defaultFields.find(f => f.id === 'uc')?.role === 'negative'
    && defaultFields.find(f => f.id === 'bangs')?.group === 'base'
    && defaultFields.find(f => f.id === 'bangs')?.default === 'on'
    && defaultFields.find(f => f.id === 'bangs')?.when?.view?.join(',') === 'front,side'
    && defaultFields.find(f => f.id === 'bangs')?.when?.head?.join(',') === 'on'
    && defaultFields.find(f => f.id === 'head_back')?.group === 'base'
    && defaultFields.find(f => f.id === 'head_back')?.default === 'on'
    && defaultFields.find(f => f.id === 'hair')?.when?.head?.join(',') === 'on'
    && defaultFields.find(f => f.id === 'eyes')?.when?.head?.join(',') === 'on'
    && defaultFields.find(f => f.id === 'face_marks')?.when?.head?.join(',') === 'on'
    && defaultFields.find(f => f.id === 'head_back')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'head_back')?.when?.head?.join(',') === 'on'
    && defaultFields.find(f => f.id === 'eyewear')?.when?.head?.join(',') === 'on'
    && (defaultFields.find(f => f.id === 'sfw_upper')?.when?.head?.length ?? -1) === 0
    && defaultFields.filter(f => f.group === 'torso').length === 8
    && defaultFields.filter(f => f.group === 'torso').every(f => f.default === 'on')
    && defaultFields.find(f => f.id === 'sfw_upper')?.when?.view?.join(',') === 'front,side'
    && defaultFields.find(f => f.id === 'sfw_upper')?.when?.upper?.join(',') === 'sfw'
    && defaultFields.find(f => f.id === 'sfw_back_upper')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'sfw_back_upper')?.when?.upper?.join(',') === 'sfw'
    && defaultFields.find(f => f.id === 'sfw_lower')?.when?.view?.join(',') === 'front,side'
    && defaultFields.find(f => f.id === 'sfw_lower')?.when?.lower?.join(',') === 'sfw'
    && defaultFields.find(f => f.id === 'sfw_back_lower')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'sfw_back_lower')?.when?.lower?.join(',') === 'sfw'
    && defaultFields.find(f => f.id === 'nsfw_back_upper')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'nsfw_back_upper')?.when?.upper?.join(',') === 'nsfw'
    && defaultFields.find(f => f.id === 'nsfw_lower')?.when?.view?.join(',') === 'front'
    && defaultFields.find(f => f.id === 'nsfw_back_lower')?.when?.view?.join(',') === 'back'
    && defaultFields.find(f => f.id === 'eyewear')?.default === 'off',
    '默认字段 role / head_back / torso 分组(8项默认on) / when / default 配置准确',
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
    customPreserved.length === 22
    && customPreserved.find(f => f.id === 'eyewear')?.default === 'off'
    && customPreserved.some(f => f.id === 'wing_style' && f.key === 'wings' && f.group === 'torso'),
    'mergeDefaultFieldsInto 恢复默认 21 项同时将旧 detail 字段无损归入 torso',
);

// 旧 schemaVersion=1 / 2 / 3 / 4 / 6 自动补齐 bangs、head_back、nsfw_back_upper 与 4 个日常 sfw_* 字段（保留自定义字段）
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
    legacyV1Upgraded.schemaVersion === 7
    && legacyV1Upgraded.fields.length === 10
    && legacyV1Upgraded.fields.slice(0, 4).map(f => f.id).join(',') === 'sfw_upper,sfw_back_upper,sfw_lower,sfw_back_lower'
    && legacyV1Upgraded.fields[5].id === 'nsfw_back_upper'
    && legacyV1Upgraded.fields[7].id === 'custom_wing'
    && legacyV1Upgraded.fields[8].id === 'head_back'
    && legacyV1Upgraded.fields[8].when.head.join(',') === 'on'
    && legacyV1Upgraded.fields[9].id === 'bangs'
    && legacyV1Upgraded.fields[9].when.view.join(',') === 'front,side'
    && legacyV1Upgraded.fields[9].when.head.join(',') === 'on'
    && legacyV1Upgraded.characters[0].group === '现代组'
    && legacyV1Upgraded.characters[0].fields.custom_wing === 'white wings',
    '旧 schemaVersion=1 文档自动无损升级至 v7（补齐 nsfw_back_upper、4 项日常身形、head_back、bangs 与 head 维度并保留自定义字段）',
);

const legacyV3Upgraded = normalizeImageCharacterStore({
    schemaVersion: 3,
    fields: [
        { id: 'face_marks', key: 'face_marks', label: '面部特征', group: 'base', role: 'positive', default: 'on', when: { view: ['front', 'side'], upper: [], lower: [] }, order: 1 },
        { id: 'body_marks', key: 'body_marks', label: '身体固定特征', group: 'base', role: 'positive', default: 'on', when: { view: [], upper: [], lower: [] }, order: 2 },
        { id: 'custom_aura', key: 'aura', label: '光环', group: 'base', role: 'positive', default: 'on', when: { view: [] }, order: 3 },
    ],
    characters: [],
});
assert(
    legacyV3Upgraded.schemaVersion === 7
    && legacyV3Upgraded.fields.map(f => f.id).join(',') === 'bangs,face_marks,head_back,body_marks,custom_aura'
    && legacyV3Upgraded.fields[0].when.head.join(',') === 'on'
    && legacyV3Upgraded.fields[1].when.head.join(',') === 'on'
    && legacyV3Upgraded.fields[2].when.head.join(',') === 'on',
    'schemaVersion=3 无损升级至 v7：插入 bangs/head_back 并自动为头部字段补齐 head:[on]',
);

const legacyV4Upgraded = normalizeImageCharacterStore({
    schemaVersion: 4,
    fields: [
        { id: 'hair', key: 'hair', label: '发型', group: 'base', role: 'positive', default: 'on', when: { view: [], upper: [], lower: [] }, order: 1 },
        { id: 'sfw_upper', key: 'sfw_upper', label: '上身日常（正）', group: 'torso', role: 'positive', default: 'on', when: { view: ['front', 'side'], upper: ['sfw'], lower: [] }, order: 2 },
    ],
    characters: [],
});
assert(
    legacyV4Upgraded.schemaVersion === 7
    && legacyV4Upgraded.fields.map(f => f.id).join(',') === 'hair,bangs,sfw_upper'
    && legacyV4Upgraded.fields[0].when.head.join(',') === 'on'
    && legacyV4Upgraded.fields[1].when.head.join(',') === 'on'
    && legacyV4Upgraded.fields[2].when.head.length === 0,
    'schemaVersion=4 无损升级至 v7：仅头部相关字段自动写入 head:[on]，并在 hair 后插入 bangs，躯干字段保持不限',
);

const legacyV2Upgraded = normalizeImageCharacterStore({
    schemaVersion: 2,
    fields: [
        { id: 'outfit_lower', key: 'outfit_lower', label: '默认下装', group: 'accessory', role: 'positive', default: 'off', when: { view: [], upper: [], lower: ['sfw'] }, order: 1 },
        { id: 'nsfw_upper', key: 'nsfw_upper', label: '上身隐私（正）', group: 'detail', role: 'positive', default: 'on', when: { view: ['front', 'side'], upper: ['nsfw'], lower: [] }, order: 2 },
    ],
});
assert(
    legacyV2Upgraded.schemaVersion === 7
    && legacyV2Upgraded.fields.length === 7
    && legacyV2Upgraded.fields.slice(0, 4).map(f => f.id).join(',') === 'sfw_upper,sfw_back_upper,sfw_lower,sfw_back_lower'
    && legacyV2Upgraded.fields[4].group === 'torso'
    && legacyV2Upgraded.fields[5].id === 'head_back'
    && legacyV2Upgraded.fields[6].id === 'bangs',
    '旧 schemaVersion=2 文档自动无损升级至 v7（detail→torso，移除 outfit_lower，补齐日常 4 字段、head_back 与 bangs）',
);

const legacyV6Upgraded = normalizeImageCharacterStore({
    schemaVersion: 6,
    fields: [
        { id: 'hair', key: 'hair', label: '发型发色', group: 'base', role: 'positive', default: 'on', when: { view: [], head: ['on'], upper: [], lower: [] }, order: 1 },
        { id: 'body', key: 'body', label: '肤色体型', group: 'base', role: 'positive', default: 'on', when: { view: [], head: [], upper: [], lower: [] }, order: 2 },
        { id: 'custom_aura', key: 'aura', label: '光环', group: 'base', role: 'positive', default: 'on', when: { view: [] }, order: 3 },
    ],
    characters: [],
});
assert(
    legacyV6Upgraded.schemaVersion === 7
    && legacyV6Upgraded.fields.map(f => f.id).join(',') === 'hair,bangs,body,custom_aura'
    && legacyV6Upgraded.fields[1].when.view.join(',') === 'front,side'
    && legacyV6Upgraded.fields[1].when.head.join(',') === 'on',
    'schemaVersion=6 无损升级至 v7：在 hair 后插入 bangs 并保留自定义字段',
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
                accessories: 'silver necklace',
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
                accessories: 'black watch',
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
        add: ['accessories', 'back_detail'],
        drop: ['eyes', 'back_detail'],
    },
    pos: 'C3',
    tags: 'sitting',
    uc: '',
}, storeDoc);
assert(
    resAddDrop.prompt.includes('silver necklace')
    && !resAddDrop.prompt.includes('blue eyes')
    && !resAddDrop.prompt.includes('twin braids at back'),
    '3 步优先级：add 启用 accessories，drop 最高优先级排除 eyes 与同在 add 中的 back_detail',
);

// 3.5 toggleFieldInCharRef 芯片往返切换
const accessoriesField = storeDoc.fields.find(f => f.id === 'accessories');
const eyesField = storeDoc.fields.find(f => f.id === 'eyes');
let refDraft = { charId: 'char_a', name: '角色A', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] };
refDraft = toggleFieldInCharRef(refDraft, accessoriesField, charA, storeDoc.fields, true);
assertDeepEqual(refDraft.add, ['accessories'], 'toggleFieldInCharRef 开启默认关字段自动写入 add');
refDraft = toggleFieldInCharRef(refDraft, accessoriesField, charA, storeDoc.fields, false);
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
    dirEntryA === '[charlib|name:角色A|alias:小A,XiaoA|on:gender,hair,eyes,eyewear,uc|off:back_detail,accessories,nsfw_upper,nsfw_back_upper,nsfw_lower,nsfw_back_lower]',
    'buildCharLibEntry 生成极简 [charlib|...] 目录（仅非空字段且反映 defaultOverrides）',
);

const dirText = buildCharLibDirectory(activeFromCard.characters, storeDoc.fields);
assert(dirText.split('\n').length === 2 && dirText.includes('[charlib|name:角色B|alias:阿B|on:canon,gender,hair,eyes|off:accessories]'), 'buildCharLibDirectory 汇总全部激活角色');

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
[char|ref:XiaoA|view:front|upper:sfw|lower:sfw|add:accessories|drop:eyes|at:B3|tags:smiling|uc:extra fingers]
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
    assembled.request.characters[0].prompt === '1girl, short silver hair, red-framed glasses, silver necklace, smiling'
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
assert(roundTrip.includes('[char|ref:角色A|add:accessories|drop:eyes|at:B3|tags:smiling|uc:extra fingers]'), 'serializeImagePlanToTags 保留规范名称与 add/drop');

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

// ============================================================
// 6. 躯干组日常/隐私互斥命中、基底继承覆盖与智绘姬角色导入
// ============================================================
const torsoChar = {
    id: 'char_torso',
    name: '身形角色',
    group: '都市日常',
    avatarPath: 'user/images/ccore_images/torso_base.jpg',
    fields: {
        gender: '1girl',
        hair: 'long black hair',
        eyewear: 'round glasses',
        sfw_upper: 'small breasts, narrow shoulders',
        sfw_back_upper: 'slender back, narrow shoulders',
        sfw_lower: 'slender legs',
        sfw_back_lower: 'slim thighs from behind',
        nsfw_upper: 'small breasts, pink nipples',
        nsfw_back_upper: 'bare back, mole on shoulder',
        nsfw_lower: 'smooth pelvis',
        nsfw_back_lower: 'small butt',
        uc: 'large breasts',
    },
    defaultOverrides: {
        eyewear: 'on',
    },
};

const variantChar = {
    id: 'char_variant',
    name: '身形角色（奇幻）',
    group: '奇幻冒险',
    extendsCharId: 'char_torso',
    aliases: ['角色奇幻版'],
    fields: {
        hair: 'long silver hair',
        body_marks: 'pointed ears',
        accessories: 'magic amulet',
    },
    defaultOverrides: {
        eyewear: 'off',
        accessories: 'on',
    },
};

const missingBaseVariant = {
    id: 'char_orphan',
    name: '失联基底变体',
    extendsCharId: 'char_deleted_base',
    fields: {
        gender: '1boy',
    },
};

const extStore = normalizeImageCharacterStore({
    fields: DEFAULT_CHARACTER_FIELDS,
    characters: [torsoChar, variantChar, missingBaseVariant],
});

// 6.1 躯干组日常 vs 隐私正/背互斥
const torsoFrontSfw = resolveCharacterEntryCore({
    ref: { charId: 'char_torso', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'walking',
}, extStore);
assert(
    torsoFrontSfw.prompt.includes('small breasts, narrow shoulders')
    && torsoFrontSfw.prompt.includes('slender legs')
    && !torsoFrontSfw.prompt.includes('pink nipples')
    && !torsoFrontSfw.prompt.includes('slender back'),
    '躯干日常正面：命中 sfw_upper + sfw_lower，跳过隐私与背面词条',
);

const torsoBackMix = resolveCharacterEntryCore({
    ref: { charId: 'char_torso', view: 'back', upper: 'nsfw', lower: 'none', add: [], drop: [] },
    tags: 'looking back',
}, extStore);
assert(
    torsoBackMix.prompt.includes('bare back, mole on shoulder')
    && !torsoBackMix.prompt.includes('slender back')
    && !torsoBackMix.prompt.includes('small butt')
    && !torsoBackMix.prompt.includes('slim thighs from behind'),
    '躯干背面混搭（上隐私/下未入镜）：命中 nsfw_back_upper 且跳过日常与下身全部词条',
);

// 6.2 基底继承：字段覆盖、留空继承、defaultOverrides='off' 屏蔽、头像继承、防环检测
assert(
    wouldCreateInheritanceCycle('char_torso', 'char_torso', extStore.characters) === true
    && wouldCreateInheritanceCycle('char_torso', 'char_variant', extStore.characters) === true
    && wouldCreateInheritanceCycle('char_variant', 'char_torso', extStore.characters) === false,
    'wouldCreateInheritanceCycle 精确拦截自引用与反向环形继承',
);

const effVariant = resolveEffectiveCharacter(extStore.characters[1], extStore.characters);
assert(
    effVariant.directBase?.id === 'char_torso'
    && effVariant.inheritedAvatar === true
    && effVariant.character.avatarPath === 'user/images/ccore_images/torso_base.jpg'
    && effVariant.inheritedFieldIds.has('gender')
    && effVariant.inheritedFieldIds.has('sfw_upper')
    && effVariant.overriddenFieldIds.has('hair')
    && effVariant.character.fields.hair === 'long silver hair'
    && effVariant.character.defaultOverrides.eyewear === 'off',
    'resolveEffectiveCharacter 正确合并字段继承、子覆盖、开关屏蔽与基底头像',
);

const resVariantFront = resolveCharacterEntryCore({
    ref: { charId: 'char_variant', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'casting spell',
}, extStore);
assert(
    resVariantFront.prompt.includes('1girl')
    && resVariantFront.prompt.includes('long silver hair')
    && !resVariantFront.prompt.includes('long black hair')
    && !resVariantFront.prompt.includes('round glasses')
    && resVariantFront.prompt.includes('pointed ears')
    && resVariantFront.prompt.includes('magic amulet')
    && resVariantFront.prompt.includes('small breasts, narrow shoulders')
    && resVariantFront.uc === 'large breasts',
    'resolveCharacterEntryCore 变体端到端装配：继承 gender/sfw_upper/uc、覆盖 hair、屏蔽 eyewear 并启用 accessories',
);

// 基底未在当前聊天激活时，激活变体仍能在 [charlib|...] 中输出完整继承字段
const activeVariantDir = buildCharLibDirectory([extStore.characters[1]], extStore.fields, extStore.characters);
assert(
    activeVariantDir.includes('[charlib|name:身形角色（奇幻）|alias:角色奇幻版|on:')
    && activeVariantDir.includes('gender')
    && activeVariantDir.includes('accessories')
    && activeVariantDir.includes('sfw_upper')
    && activeVariantDir.includes('off:eyewear'),
    'buildCharLibDirectory 传入完整角色池后，未激活基底时变体仍输出继承后的 on/off 目录',
);

const resOrphan = resolveCharacterEntryCore({
    ref: { charId: 'char_orphan', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'standing',
}, extStore);
assert(
    resOrphan.missing === false
    && resOrphan.warning.includes('基底')
    && resOrphan.prompt === '1boy, standing',
    '继承基底被删时优雅附带 warning 并保留自有字段正常出图',
);

// 6.3 头像库多图归一化 / 继承 & head_back 视角装配
const multiAvatarChar = normalizeCharacterEntry({
    id: 'c_multi',
    name: '多头像角色',
    avatarPath: 'user/images/ccore_images/a2.jpg',
    avatarPaths: ['user/images/ccore_images/a1.jpg', 'user/images/ccore_images/a2.jpg', 'user/images/ccore_images/a1.jpg'],
    fields: {
        gender: '1girl',
        bangs: 'blunt bangs, sidelocks',
        face_marks: 'beauty mark under eye',
        head_back: 'low bun, hairpin at back',
    },
});
assert(
    multiAvatarChar.avatarPaths.length === 2
    && multiAvatarChar.avatarPath === 'user/images/ccore_images/a2.jpg',
    'normalizeCharacterEntry 去重保留 avatarPaths 并保持当前选中 avatarPath 同步',
);

const autoSyncedAvatarChar = normalizeCharacterEntry({
    id: 'c_sync',
    name: '单头向后兼容角色',
    avatarPath: 'user/images/ccore_images/only.jpg',
});
assert(
    autoSyncedAvatarChar.avatarPaths.length === 1
    && autoSyncedAvatarChar.avatarPaths[0] === 'user/images/ccore_images/only.jpg',
    '旧单图 avatarPath 自动同步进 avatarPaths[0]',
);

const multiAvatarVariant = normalizeCharacterEntry({
    id: 'c_multi_var',
    name: '多头像变体',
    extendsCharId: 'c_multi',
});
const effMultiVar = resolveEffectiveCharacter(multiAvatarVariant, [multiAvatarChar, multiAvatarVariant]);
assert(
    effMultiVar.inheritedAvatar === true
    && effMultiVar.character.avatarPath === 'user/images/ccore_images/a2.jpg'
    && effMultiVar.character.avatarPaths.length === 2,
    'resolveEffectiveCharacter 完整继承基底的 avatarPaths 与当前 avatarPath',
);

const headBackStore = normalizeImageCharacterStore({
    fields: DEFAULT_CHARACTER_FIELDS,
    characters: [multiAvatarChar],
});
const headFrontRes = resolveCharacterEntryCore({
    ref: { charId: 'c_multi', view: 'front', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'smiling',
}, headBackStore);
const headSideRes = resolveCharacterEntryCore({
    ref: { charId: 'c_multi', view: 'side', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'looking sideways',
}, headBackStore);
const headOffRes = resolveCharacterEntryCore({
    ref: { charId: 'c_multi', view: 'front', head: 'off', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'hands close-up',
}, headBackStore);
const headBackRes = resolveCharacterEntryCore({
    ref: { charId: 'c_multi', view: 'back', upper: 'sfw', lower: 'sfw', add: [], drop: [] },
    tags: 'looking away',
}, headBackStore);
assert(
    headFrontRes.prompt.includes('beauty mark under eye')
    && headFrontRes.prompt.includes('blunt bangs, sidelocks')
    && !headFrontRes.prompt.includes('low bun, hairpin at back')
    && headSideRes.prompt.includes('blunt bangs, sidelocks')
    && !headOffRes.prompt.includes('blunt bangs, sidelocks')
    && headBackRes.prompt.includes('low bun, hairpin at back')
    && !headBackRes.prompt.includes('blunt bangs, sidelocks')
    && !headBackRes.prompt.includes('beauty mark under eye'),
    'bangs/face_marks 仅在 front/side 且 head:on 命中，head_back 仅在 view:back 命中',
);

// 6.4 智绘姬（st-chatu8）角色字段精确映射、多头像提取与冲突导入规划
const mockChatu8Source = {
    characterPresets: {
        '卡A-爱丽丝': {
            chineseName: '身形角色',
            englishName: 'Alice|Alicia',
            triggers: '小爱, 爱丽丝',
            characterTraits: '1girl, blonde hair, blue dress',
            facialFeatures: 'mole under left eye',
            facialFeaturesBack: 'braided hair back, black ribbon',
            upperBodySFW: 'small breasts, narrow shoulders',
            upperBodySFWBack: 'slender back, bare nape',
            fullBodySFW: 'long legs, slim legs',
            fullBodySFWBack: 'slim legs from behind, small butt',
            upperBodyNSFW: 'pink nipples, perky breasts',
            upperBodyNSFWBack: 'bare back, dimples of Venus',
            fullBodyNSFW: 'smooth pelvis',
            fullBodyNSFWBack: 'toned butt',
            negativePrompt: 'lowres, bad hands',
            outfit: 'school uniform',
            photoImageIds: ['img_1', 'img_2'],
            currentPhotoIndex: 1,
            details: {
                eyes: 'emerald eyes',
            },
        },
        BobPreset: {
            name: '鲍勃',
            triggers: 'Bobby',
            appearance: '1boy, brown hair, jacket',
            fullBodySFW: 'long legs, muscular calves',
            negativeTraits: '3d, realistic',
            photoImageIds: ['bob_1'],
        },
    },
    configImageStorage: {
        img_1: { path: 'user/images/chatu8/alice_1.png' },
        img_2: { path: 'user/images/chatu8/alice_2.png' },
        bob_1: { path: 'user/images/chatu8/bob_1.png' },
    },
};

const extractedChatu8 = extractChatu8Characters(mockChatu8Source);
assert(
    extractedChatu8.items.length === 2
    && extractedChatu8.items[0].name === '身形角色'
    && extractedChatu8.items[0].aliases.join(',') === 'Alice,Alicia,小爱,爱丽丝'
    && extractedChatu8.items[0].positiveTags === '1girl, blonde hair, blue dress'
    && extractedChatu8.items[0].structuredFields.eyes === 'emerald eyes'
    && extractedChatu8.items[0].structuredFields.face_marks === 'mole under left eye'
    && extractedChatu8.items[0].structuredFields.head_back === 'braided hair back, black ribbon'
    && extractedChatu8.items[0].structuredFields.sfw_upper === 'small breasts, narrow shoulders'
    && extractedChatu8.items[0].structuredFields.sfw_back_upper === 'slender back, bare nape'
    && extractedChatu8.items[0].structuredFields.sfw_lower === 'long legs, slim legs'
    && extractedChatu8.items[0].structuredFields.sfw_back_lower === 'slim legs from behind, small butt'
    && extractedChatu8.items[0].structuredFields.nsfw_upper === 'pink nipples, perky breasts'
    && extractedChatu8.items[0].structuredFields.nsfw_back_upper === 'bare back, dimples of Venus'
    && extractedChatu8.items[0].structuredFields.nsfw_lower === 'smooth pelvis'
    && extractedChatu8.items[0].structuredFields.nsfw_back_lower === 'toned butt'
    && extractedChatu8.items[0].outfitTags === 'school uniform'
    && extractedChatu8.items[0].negativeTags === 'lowres, bad hands'
    && extractedChatu8.items[0].avatarRefs.length === 2
    && extractedChatu8.items[0].activeAvatarIndex === 1
    && extractedChatu8.items[0].avatarRef?.imageId === 'img_2'
    && extractedChatu8.items[0].avatarRef?.serverPath === 'user/images/chatu8/alice_2.png'
    && extractedChatu8.items[1].structuredFields.sfw_lower === 'long legs, muscular calves'
    && extractedChatu8.items[1].negativeTags === '3d, realistic',
    'extractChatu8Characters 精确映射 characterTraits/facialFeatures/facialFeaturesBack/SFW与NSFW正背8字段/negativePrompt 及多头像清单',
);

const planSkip = planChatu8CharacterImport(extractedChatu8.items, extStore.characters, {
    conflictMode: 'skip',
    targetFieldId: 'body',
    group: '智绘姬导入',
    avatarGalleryBySourceKey: {
        BobPreset: {
            paths: ['user/images/ccore_images/bob_1.png', 'user/images/ccore_images/bob_2.png'],
            activePath: 'user/images/ccore_images/bob_2.png',
        },
    },
});
assert(
    planSkip.skippedCount === 1
    && planSkip.createdCount === 1
    && planSkip.toUpsert.length === 1
    && planSkip.toUpsert[0].name === '鲍勃'
    && planSkip.toUpsert[0].group === '智绘姬导入'
    && planSkip.toUpsert[0].fields.body === '1boy, brown hair, jacket'
    && planSkip.toUpsert[0].fields.sfw_lower === 'long legs, muscular calves'
    && planSkip.toUpsert[0].fields.uc === '3d, realistic'
    && planSkip.toUpsert[0].avatarPath === 'user/images/ccore_images/bob_2.png'
    && planSkip.toUpsert[0].avatarPaths.length === 2,
    'planChatu8CharacterImport skip 模式写入全部导入头像到 avatarPaths 并激活当前头像',
);

const planOverwrite = planChatu8CharacterImport(extractedChatu8.items, extStore.characters, {
    conflictMode: 'overwrite',
    targetFieldId: 'body',
    group: '覆盖组',
    avatarGalleryBySourceKey: {
        '卡A-爱丽丝': {
            paths: ['user/images/ccore_images/alice_new_1.png', 'user/images/ccore_images/alice_new_2.png'],
            activePath: 'user/images/ccore_images/alice_new_2.png',
        },
    },
});
const overwrittenAlice = planOverwrite.toUpsert.find(c => c.id === 'char_torso');
assert(
    planOverwrite.updatedCount === 1
    && planOverwrite.createdCount === 1
    && overwrittenAlice
    && overwrittenAlice.fields.gender === '1girl'
    && overwrittenAlice.fields.sfw_upper === 'small breasts, narrow shoulders'
    && overwrittenAlice.fields.body === '1girl, blonde hair, blue dress'
    && overwrittenAlice.fields.face_marks === 'mole under left eye'
    && overwrittenAlice.fields.head_back === 'braided hair back, black ribbon'
    && overwrittenAlice.fields.eyes === 'emerald eyes'
    && overwrittenAlice.fields.outfit_upper === undefined
    && overwrittenAlice.fields.uc === 'lowres, bad hands'
    && overwrittenAlice.avatarPath === 'user/images/ccore_images/alice_new_2.png'
    && overwrittenAlice.avatarPaths.includes('user/images/ccore_images/torso_base.jpg')
    && overwrittenAlice.avatarPaths.length === 3,
    'planChatu8CharacterImport overwrite 模式保留原 id/未覆盖字段、合并头像库并写入新增分字段',
);

const planDuplicate = planChatu8CharacterImport(extractedChatu8.items, extStore.characters, {
    conflictMode: 'duplicate',
    targetFieldId: 'body',
    group: '副本组',
});
assert(
    planDuplicate.createdCount === 2
    && planDuplicate.toUpsert.some(c => c.name === '身形角色 (2)' && c.id !== 'char_torso'),
    'planChatu8CharacterImport duplicate 模式自动重命名为 (2) 新建副本',
);

// 6.5 头部正交维度 head: on / off（无头局部特写 vs 大头特写）与解析往返
const headDimChar = normalizeCharacterEntry({
    id: 'c_head_dim',
    name: '头维角色',
    fields: {
        gender: '1girl',
        hair: 'silver hair',
        eyes: 'blue eyes',
        face_marks: 'tear mole',
        head_back: 'low twin tails',
        back_detail: 'black angel wings',
        eyewear: 'round glasses',
        sfw_upper: 'small breasts',
        sfw_lower: 'slender legs',
        nsfw_back_upper: 'bare back',
        uc: 'long hair',
    },
    defaultOverrides: { eyewear: 'on' },
});
const headDimStore = normalizeImageCharacterStore({
    fields: DEFAULT_CHARACTER_FIELDS,
    characters: [headDimChar],
});

// 无头下身特写：head:off + upper:none + lower:sfw
const headlessLower = resolveCharacterEntryCore({
    ref: { charId: 'c_head_dim', view: 'front', head: 'off', upper: 'none', lower: 'sfw', add: [], drop: [] },
    tags: 'thighhighs, standing',
}, headDimStore);
assert(
    headlessLower.prompt.includes('1girl')
    && headlessLower.prompt.includes('slender legs')
    && !headlessLower.prompt.includes('silver hair')
    && !headlessLower.prompt.includes('blue eyes')
    && !headlessLower.prompt.includes('tear mole')
    && !headlessLower.prompt.includes('round glasses')
    && !headlessLower.prompt.includes('small breasts')
    && headlessLower.uc === 'long hair',
    'head:off 无头下身特写：精确跳过全部头部字段与上身字段，仅保留 gender 与 sfw_lower',
);

// 无头裸背特写：view:back + head:off + upper:nsfw + lower:none
const headlessBack = resolveCharacterEntryCore({
    ref: { charId: 'c_head_dim', view: 'back', head: 'off', upper: 'nsfw', lower: 'none', add: [], drop: [] },
    tags: 'from behind',
}, headDimStore);
assert(
    headlessBack.prompt.includes('black angel wings')
    && headlessBack.prompt.includes('bare back')
    && !headlessBack.prompt.includes('silver hair')
    && !headlessBack.prompt.includes('low twin tails'),
    'head:off 无头裸背特写：保留背面躯干与背翼，自动屏蔽后脑勺/头发',
);

// 大头特写：view:front + head:on + upper:none + lower:none
const portraitHeadOnly = resolveCharacterEntryCore({
    ref: { charId: 'c_head_dim', view: 'front', head: 'on', upper: 'none', lower: 'none', add: [], drop: [] },
    tags: 'portrait, close-up',
}, headDimStore);
assert(
    portraitHeadOnly.prompt.includes('silver hair')
    && portraitHeadOnly.prompt.includes('blue eyes')
    && portraitHeadOnly.prompt.includes('tear mole')
    && !portraitHeadOnly.prompt.includes('small breasts')
    && !portraitHeadOnly.prompt.includes('slender legs'),
    'head:on + upper/lower:none 大头特写：完整保留头部特征，屏蔽躯干上下身',
);

// 规划协议解析与反向序列化：head:off 保留，head:on 默认省略
const headParseOff = parseImagePlanText(
    '<image>\n[scene|pos:腿部特写。|tags:1girl, close-up, legs]\n[char|ref:头维角色|view:front|head:off|upper:none|lower:sfw|tags:white socks]\n</image>',
    { messageText: '腿部特写。', resolveCharacterRef: (n) => ({ charId: 'c_head_dim', name: n }) },
);
const headSerializedOff = serializeImagePlanToTags({ slots: headParseOff.slots });
const headParseOn = parseImagePlanText(
    '<image>\n[scene|pos:日常镜头。|tags:1girl]\n[char|ref:头维角色|tags:smiling]\n</image>',
    { messageText: '日常镜头。', resolveCharacterRef: (n) => ({ charId: 'c_head_dim', name: n }) },
);
const headSerializedOn = serializeImagePlanToTags({ slots: headParseOn.slots });
assert(
    headParseOff.slots[0]?.prompt?.characters[0]?.ref?.head === 'off'
    && headSerializedOff.includes('head:off')
    && headParseOn.slots[0]?.prompt?.characters[0]?.ref?.head === 'on'
    && !headSerializedOn.includes('head:'),
    'parseImagePlanText 与 serializeImagePlanToTags 精确解析保留 head:off 并在默认 head:on 时零冗余省略',
);

// 6.6 孤立头像识别与安全垃圾回收（仅清理 ccore_images/char_avatar_* 且未被其他角色引用的文件）
const orphanCheck = findOrphanAvatarPaths(
    [
        'user/images/ccore_images/char_avatar_unused.jpg',
        '/user/images/ccore_images/char_avatar_shared.png',
        'user/images/ccore_images/slot_scene_1.png',
        'user/images/other_dir/char_avatar_external.png',
    ],
    [
        {
            id: 'c_keep',
            name: '保留角色',
            avatarPath: 'user/images/ccore_images/char_avatar_shared.png',
            avatarPaths: ['user/images/ccore_images/char_avatar_shared.png'],
        },
    ],
);
assert(
    orphanCheck.length === 1
    && orphanCheck[0] === 'user/images/ccore_images/char_avatar_unused.jpg',
    'findOrphanAvatarPaths 仅回收无引用 char_avatar_* 文件，保护共享头像、正文配图与外部路径',
);

if (failures > 0) {
    console.error(`\n❌ 总计失败: ${failures}`);
    process.exit(1);
}
console.log('\n🎉 M3 全部验证通过！');
