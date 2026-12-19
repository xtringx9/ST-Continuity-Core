// M1 回归验证：imageConfigTemplate / presetResolverCore / naiPayload / zipExtractor / imageConfigDiff
// 运行：node scripts/verify_image_m1.mjs

import zlib from 'node:zlib';

import {
    IMAGE_CONFIG_KEY,
    NAI_MODES,
    DEFAULT_IMAGE_CONFIG,
    createDefaultImageConfig,
    parseImageSize,
    normalizeImageConfig,
    validateImageConfig,
} from '../src/config/imageConfigTemplate.js';
import {
    joinPromptParts,
    stripPromptChineseTranslations,
    mergePresetList,
    resolvePresetFromSources,
    applyPresetToPrompts,
} from '../src/services/image/presetResolverCore.js';
import {
    isV4PlusModel,
    buildNaiGenerateUrl,
    buildStCorsProxyUrl,
    parseNaiGridPos,
    buildNaiDirectPayload,
    buildStNaiPayload,
} from '../src/services/image/naiPayload.js';
import {
    bytesToBase64,
    base64ToBytes,
    detectImageFormat,
    extractImageFromZip,
    extractImageFromResponse,
} from '../src/services/image/zipExtractor.js';
import {
    maskApiKey,
    generateImageConfigChangesSummary,
} from '../src/services/image/imageConfigDiff.js';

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
// 1. imageConfigTemplate.js
// ============================================================
assert(IMAGE_CONFIG_KEY === 'image_config', 'IMAGE_CONFIG_KEY === image_config');
assertDeepEqual(NAI_MODES, ['direct', 'proxy', 'st'], 'NAI_MODES 包含 direct/proxy/st');

const def1 = createDefaultImageConfig();
const def2 = createDefaultImageConfig();
def1.nai.model = 'mutated';
def1.nai.profiles.push({ id: 'x', name: 'x' });
assert(
    def2.nai.model === DEFAULT_IMAGE_CONFIG.nai.model && def2.nai.profiles.length === 0,
    'createDefaultImageConfig 返回深拷贝且互不污染',
);

assertDeepEqual(parseImageSize('832x1216'), { width: 832, height: 1216 }, 'parseImageSize 解析标准竖图');
assertDeepEqual(parseImageSize('1216 × 832'), { width: 1216, height: 832 }, 'parseImageSize 支持 × 与空格');
assertDeepEqual(parseImageSize('500x700'), { width: 512, height: 704 }, 'parseImageSize 自动对齐 64 倍数');
assertDeepEqual(parseImageSize('bad'), { width: 832, height: 1216 }, 'parseImageSize 非法串回退默认');

const norm = normalizeImageConfig({
    enabled: true,
    nai: {
        mode: 'invalid-mode',
        endpoint: '  ',
        apiKey: '  pst-abc  ',
        defaultSize: '890x1150',
        steps: 99,
        scale: -3,
        profiles: [
            { id: 'p1', name: '主线', mode: 'proxy', endpoint: 'https://example.com', apiKey: 'k1' },
            { id: 'p1', name: '重复ID', mode: 'direct', endpoint: 'https://x.com', apiKey: 'k2' },
            { id: 'p2', name: '   ', mode: 'direct' },
        ],
    },
    prompt: { recentFloors: 99 },
    display: { sizeMode: 'percent', maxHeight: 50, widthPercent: 150 },
});
assert(norm.nai.mode === 'direct', 'normalizeImageConfig 非法 mode 回退 direct');
assert(norm.nai.endpoint === DEFAULT_IMAGE_CONFIG.nai.endpoint, 'normalizeImageConfig 空 endpoint 回退默认');
assert(norm.nai.apiKey === 'pst-abc', 'normalizeImageConfig trim apiKey');
assert(norm.nai.defaultSize === '896x1152', 'normalizeImageConfig defaultSize 64 对齐');
assert(norm.nai.steps === 50 && norm.nai.scale === 0, 'normalizeImageConfig 夹紧 steps/scale');
assert(norm.nai.profiles.length === 1 && norm.nai.profiles[0].id === 'p1', 'normalizeImageConfig 过滤空名并按 id 去重 profiles');
assert(norm.prompt.recentFloors === 20 && norm.display.sizeMode === 'percent' && norm.display.maxHeight === 120 && norm.display.widthPercent === 100, 'normalizeImageConfig 夹紧 recentFloors/maxHeight/widthPercent');

assert(validateImageConfig(createDefaultImageConfig()).isValid === true, '默认配置通过 validateImageConfig');
assert(validateImageConfig({ nai: { mode: 'direct', endpoint: 'ftp://bad.local', steps: 28, scale: 5 } }).isValid === false, '拒绝 ftp 协议 endpoint');
assert(validateImageConfig({ nai: { mode: 'st', endpoint: '', steps: 28, scale: 5, defaultSize: '832x1216' } }).isValid === true, 'st 模式不强制检查 endpoint');

// ============================================================
// 2. presetResolverCore.js
// ============================================================
assert(
    joinPromptParts(['2::artist::, ', ' , 1girl, {masterpiece}, ', '', 'best quality']) === '2::artist::, 1girl, {masterpiece}, best quality',
    'joinPromptParts 清理首尾逗号且不破坏 NAI 权重语法',
);

const localPresets = [
    { id: 'np_1', name: '油画风', tags: ['厚涂'], favorite: true },
    { id: 'np_missing', name: '已删除预设', tags: [], favorite: false },
];
const externalYushe = {
    '油画风': { fixedPrompt: 'oil painting, ', fixedPrompt_end: ', dramatic lighting', negativePrompt: 'blurry, ' },
    '仅外部预设': { fixedPrompt: 'anime, ', fixedPrompt_end: '', negativePrompt: 'lowres' },
};

const merged = mergePresetList(localPresets, externalYushe);
assert(merged.length === 3, 'mergePresetList 合并本地与外部并集');
assert(merged.find(p => p.name === '仅外部预设')?.id === 'ext:仅外部预设', '仅外部预设生成 ext: 虚拟 id');
assert(merged.find(p => p.name === '已删除预设')?.available === false, '外部缺失预设标记 available=false');

const byId = resolvePresetFromSources('np_1', { localPresets, externalYushe });
assert(byId.status === 'ok' && byId.name === '油画风', '按本地 id 解析预设');

const byExt = resolvePresetFromSources('ext:仅外部预设', { localPresets, externalYushe });
assert(byExt.status === 'ok' && byExt.prefix === 'anime, ', '按 ext:name 解析预设');

const byName = resolvePresetFromSources('油画风', { localPresets, externalYushe });
assert(byName.status === 'ok' && byName.id === 'np_1', '按预设 name 解析预设');

const byDefault = resolvePresetFromSources('', { localPresets, externalYushe, defaultPresetId: 'np_1' });
assert(byDefault.status === 'ok' && byDefault.name === '油画风', '空引用回退 defaultPresetId');

const missingRes = resolvePresetFromSources('np_missing', { localPresets, externalYushe });
assert(missingRes.status === 'missing' && missingRes.missing === true, '外部缺失预设返回 missing 状态而非抛错');

const noneRes = resolvePresetFromSources('', { localPresets, externalYushe, defaultPresetId: '' });
assert(noneRes.status === 'none' && noneRes.missing === false, '无预设且无默认时返回 none');

const applied = applyPresetToPrompts({ prompt: '1girl, castle', negative: 'bad hands', preset: byId });
assertDeepEqual(applied, {
    positive: 'oil painting, 1girl, castle, dramatic lighting',
    negative: 'blurry, bad hands',
}, 'applyPresetToPrompts 正确拼接前后缀与通用负面');

// ============================================================
// 3. naiPayload.js
// ============================================================
assert(isV4PlusModel('nai-diffusion-4-5-full') === true, '识别 V4.5 为 V4+ 模型');
assert(isV4PlusModel('nai-diffusion-4-curated-preview') === true, '识别 V4 为 V4+ 模型');
assert(isV4PlusModel('nai-diffusion-5-full') === true, '识别未来 V5 为 V4+ 模型');
assert(isV4PlusModel('nai-diffusion-3') === false && isV4PlusModel('nai-diffusion-furry-3') === false, 'V3 非 V4+ 模型');

assert(buildNaiGenerateUrl('https://image.novelai.net/') === 'https://image.novelai.net/ai/generate-image', 'buildNaiGenerateUrl 拼接后缀');
assert(buildNaiGenerateUrl('https://proxy.example.com/ai/generate-image') === 'https://proxy.example.com/ai/generate-image', 'buildNaiGenerateUrl 不重复拼接');
assert(
    buildStCorsProxyUrl('https://proxy.example.com/') === '/proxy/https%3A%2F%2Fproxy.example.com%2Fai%2Fgenerate-image',
    'buildStCorsProxyUrl 生成 ST /proxy/:encodedUrl',
);

assertDeepEqual(parseNaiGridPos('A1'), { x: 0.1, y: 0.1, explicit: true }, 'parseNaiGridPos A1');
assertDeepEqual(parseNaiGridPos('C3'), { x: 0.5, y: 0.5, explicit: true }, 'parseNaiGridPos C3');
assertDeepEqual(parseNaiGridPos('E5'), { x: 0.9, y: 0.9, explicit: true }, 'parseNaiGridPos E5');
assertDeepEqual(parseNaiGridPos('0.25, 0.75'), { x: 0.25, y: 0.75, explicit: true }, 'parseNaiGridPos 浮点坐标');
assertDeepEqual(parseNaiGridPos(''), { x: 0.5, y: 0.5, explicit: false }, 'parseNaiGridPos 空值回退中心');

const v4Payload = buildNaiDirectPayload({
    prompt: '1girl, 1boy, sunlight',
    negative: 'blurry',
    model: 'nai-diffusion-4-5-full',
    width: 832,
    height: 1216,
    steps: 28,
    scale: 5,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    seed: 12345,
    characters: [
        { pos: 'B3', prompt: '1girl, silver hair', uc: 'long nails' },
        { pos: 'D3', prompt: '1boy, black coat', uc: '' },
    ],
});
assert(v4Payload.parameters.v4_prompt?.caption?.base_caption === '1girl, 1boy, sunlight', 'V4+ 载荷包含 v4_prompt.caption.base_caption');
assert(v4Payload.parameters.params_version === 3, 'V4.5 载荷 params_version === 3');
assert(v4Payload.parameters.v4_prompt?.caption?.char_captions?.length === 2, 'V4+ 载荷包含 2 个 char_captions');
assert(v4Payload.parameters.use_coords === true && v4Payload.parameters.v4_prompt.use_coords === true, 'V4+ 显式坐标开启 use_coords');
assert(v4Payload.parameters.v4_negative_prompt?.caption?.char_captions?.[0]?.char_caption === 'long nails', 'V4+ 包含角色独立 UC');

const v5Payload = buildNaiDirectPayload({
    prompt: '1girl, sunset',
    negative: 'lowres',
    model: 'nai-diffusion-5-full',
    seed: 777,
    characters: [{ pos: 'C3', prompt: '1girl, smile', uc: 'extra fingers' }],
});
assert(
    v5Payload.parameters.params_version === 4
    && v5Payload.parameters.v4_prompt?.caption?.base_caption === '1girl, sunset'
    && v5Payload.parameters.v4_prompt?.caption?.char_captions?.length === 1,
    'V5 模型载荷使用 params_version: 4 且保留 v4_prompt 结构',
);

const v3Payload = buildNaiDirectPayload({
    prompt: '1girl, ruins',
    negative: 'blurry',
    model: 'nai-diffusion-3',
    seed: 99,
    characters: [{ pos: 'C3', prompt: '1girl, silver hair', uc: 'blurry, extra fingers' }],
});
assert(v3Payload.parameters.v4_prompt === undefined, 'V3 载荷不含 v4_prompt');
assert(v3Payload.input === '1girl, ruins, silver hair', 'V3 载荷合并角色词并去重 1girl');
assert(v3Payload.parameters.negative_prompt === 'blurry, extra fingers', 'V3 载荷合并角色 UC 并去重 blurry');

const stPayload = buildStNaiPayload({
    prompt: '1girl',
    negative: 'lowres',
    model: 'nai-diffusion-4-5-full',
    width: 832,
    height: 1216,
    steps: 28,
    scale: 5,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    seed: 42,
});
assert(stPayload.scheduler === 'karras' && stPayload.negative_prompt === 'lowres' && stPayload.seed === 42, 'ST 载荷字段与 /api/novelai/generate-image 对齐');

// ============================================================
// 4. zipExtractor.js
// ============================================================
const fakePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    1, 2, 3, 4, 5, 6, 7, 8,
]);
const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

assert(detectImageFormat(fakePng) === 'png', 'detectImageFormat 识别 PNG');
assert(detectImageFormat(fakeJpeg) === 'jpeg', 'detectImageFormat 识别 JPEG');
assertDeepEqual(Array.from(base64ToBytes(bytesToBase64(fakePng))), Array.from(fakePng), 'bytesToBase64 与 base64ToBytes 往返一致');

const rawExtracted = await extractImageFromResponse(fakePng.buffer);
assert(rawExtracted.format === 'png' && rawExtracted.bytes.length === fakePng.length, 'extractImageFromResponse 直出裸 PNG');

function buildTestZip(entries, { useDataDescriptor = false } = {}) {
    const localParts = [];
    const cdParts = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const raw = Buffer.from(entry.data);
        const method = entry.method ?? 0;
        const compressed = method === 8 ? zlib.deflateRawSync(raw) : raw;
        const flags = useDataDescriptor ? 0x0008 : 0x0000;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(flags, 6);
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt32LE(0, 14);
        lfh.writeUInt32LE(useDataDescriptor ? 0 : compressed.length, 18);
        lfh.writeUInt32LE(useDataDescriptor ? 0 : raw.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);

        localParts.push(lfh, nameBuf, compressed);

        let ddLen = 0;
        if (useDataDescriptor) {
            const dd = Buffer.alloc(16);
            dd.writeUInt32LE(0x08074b50, 0);
            dd.writeUInt32LE(0, 4);
            dd.writeUInt32LE(compressed.length, 8);
            dd.writeUInt32LE(raw.length, 12);
            localParts.push(dd);
            ddLen = 16;
        }

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(flags, 8);
        cd.writeUInt16LE(method, 10);
        cd.writeUInt32LE(0, 16);
        cd.writeUInt32LE(compressed.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt16LE(0, 30);
        cd.writeUInt16LE(0, 32);
        cd.writeUInt32LE(offset, 42);
        cdParts.push(cd, nameBuf);

        offset += 30 + nameBuf.length + compressed.length + ddLen;
    }

    const cdSize = cdParts.reduce((s, b) => s + b.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(offset, 16);

    return Buffer.concat([...localParts, ...cdParts, eocd]);
}

const storedZip = buildTestZip([{ name: 'image_0.png', data: fakePng, method: 0 }]);
const outStored = await extractImageFromZip(storedZip);
assertDeepEqual(Array.from(outStored.bytes), Array.from(fakePng), 'extractImageFromZip 解出 STORED PNG');

const deflatedZip = buildTestZip([
    { name: '__MACOSX/._image_0.png', data: Buffer.from('junk'), method: 0 },
    { name: 'image_0.png', data: fakePng, method: 8 },
]);
const outDeflated = await extractImageFromZip(deflatedZip);
assert(outDeflated.filename === 'image_0.png', 'extractImageFromZip 跳过 __MACOSX 垃圾目录');
assertDeepEqual(Array.from(outDeflated.bytes), Array.from(fakePng), 'extractImageFromZip 解出 DEFLATE PNG');

const ddZip = buildTestZip([{ name: 'dd_image.png', data: fakePng, method: 8 }], { useDataDescriptor: true });
const outDd = await extractImageFromResponse(ddZip);
assertDeepEqual(Array.from(outDd.bytes), Array.from(fakePng), 'extractImageFromResponse 支持 bit 3 Data Descriptor ZIP');

// ============================================================
// 5. imageConfigDiff.js (ChangesSummary)
// ============================================================
assert(maskApiKey('') === '(空)', 'maskApiKey 空值返回 (空)');
assert(maskApiKey('short') === '已设置 (长度 5)', 'maskApiKey 短密钥不泄露内容');
assert(maskApiKey('pst-123456789xyz') === 'pst-***xyz (长度 16)', 'maskApiKey 长密钥掩码脱敏');

const baseDiffCfg = createDefaultImageConfig();
baseDiffCfg.nai.profiles = [
    { id: 'pf1', name: '官网', mode: 'direct', endpoint: 'https://image.novelai.net', apiKey: 'pst-old-secret-111' },
    { id: 'pf2', name: '待删除', mode: 'proxy', endpoint: 'https://old.proxy.test', apiKey: 'pst-del-secret-222' },
];

const noChangeSummary = generateImageConfigChangesSummary(baseDiffCfg, JSON.parse(JSON.stringify(baseDiffCfg)));
assert(noChangeSummary.hasChanges === false && noChangeSummary.count === 0, '无变更时 hasChanges === false');

const nextDiffCfg = JSON.parse(JSON.stringify(baseDiffCfg));
nextDiffCfg.enabled = true;
nextDiffCfg.nai.mode = 'proxy';
nextDiffCfg.nai.apiKey = 'pst-super-secret-999';
nextDiffCfg.nai.steps = 32;
nextDiffCfg.nai.defaultPresetId = 'np_1';
nextDiffCfg.prompt.promptGroupIds = ['pg_100'];
nextDiffCfg.display.maxHeight = 640;
nextDiffCfg.nai.profiles = [
    { id: 'pf1', name: '官网', mode: 'direct', endpoint: 'https://image.novelai.net', apiKey: 'pst-new-secret-333' },
    { id: 'pf3', name: '新增反代', mode: 'proxy', endpoint: 'https://new.proxy.test', apiKey: 'pst-add-secret-444' },
];

const diffSummary = generateImageConfigChangesSummary(baseDiffCfg, nextDiffCfg, {
    presetNameById: new Map([['np_1', '油画风']]),
    promptGroupNameById: new Map([['pg_100', '生图']]),
});

assert(diffSummary.hasChanges === true && diffSummary.count === 10, '精确统计 10 项配置与档案变更');
assert(diffSummary.html.includes('<h4>基础设置</h4>') && diffSummary.html.includes('<h4>NAI 连接配置</h4>'), '变更摘要包含按分组标题');
assert(diffSummary.html.includes('油画风 (np_1)') && diffSummary.html.includes('生图 (pg_100)'), '变更摘要映射可读预设名与提示词组名');
assert(diffSummary.html.includes('新增档案「新增反代」') && diffSummary.html.includes('修改档案「官网」') && diffSummary.html.includes('删除档案'), '变更摘要覆盖档案增删改');
assert(
    !diffSummary.html.includes('pst-super-secret-999')
    && !diffSummary.html.includes('pst-new-secret-333')
    && !diffSummary.html.includes('pst-add-secret-444'),
    '变更摘要绝不泄露 API Token 明文',
);

// === 中文翻译括号清洗（仅组装/发送期，不破坏英文括号与权重语法） ===
assert(
    stripPromptChineseTranslations('1girl（一个女孩）, alice (fate), 1.5::artist:sleeptight::（画师）, ((masterpiece))（杰作）， {soft lighting}(柔光), [lowres], source#hugging（拥抱）, （纯翻译）, foo（外（内））')
    === '1girl, alice (fate), 1.5::artist:sleeptight::, ((masterpiece)), {soft lighting}, [lowres], source#hugging, foo',
    'stripPromptChineseTranslations 清洗全/半角中文括号并保留英文括号与 NAI 权重语法',
);

const cleanedPresetApplied = applyPresetToPrompts({
    prompt: '1girl（女孩）, beach (sunny)',
    negative: 'bad hands（坏手）',
    preset: { status: 'ok', prefix: 'masterpiece（杰作）', suffix: 'best quality(高质量)', negative: 'lowres（低清）' },
});
assert(
    cleanedPresetApplied.positive === 'masterpiece, 1girl, beach (sunny), best quality'
    && cleanedPresetApplied.negative === 'lowres, bad hands',
    'applyPresetToPrompts 自动清洗预设与正负提示词中的中文翻译',
);

const cleanedV4Payload = buildNaiDirectPayload({
    prompt: 'scenery（风景）, sunset (warm)',
    negative: 'blurry（模糊）',
    model: 'nai-diffusion-4-5-full',
    seed: 1,
    characters: [
        { pos: 'C3', prompt: 'hatsune miku (vocaloid)（初音未来）, smile(微笑)', uc: 'extra fingers（多余手指）' },
        { pos: 'A1', prompt: '（仅中文备注）', uc: '' },
    ],
});
assert(
    cleanedV4Payload.input === 'scenery, sunset (warm)'
    && cleanedV4Payload.parameters.negative_prompt === 'blurry'
    && cleanedV4Payload.parameters.v4_prompt.caption.char_captions.length === 1
    && cleanedV4Payload.parameters.v4_prompt.caption.char_captions[0].char_caption === 'hatsune miku (vocaloid), smile'
    && cleanedV4Payload.parameters.v4_negative_prompt.caption.char_captions[0].char_caption === 'extra fingers',
    'buildNaiDirectPayload 清洗主提示词/负面及 V4 角色词条，并过滤清洗后为空的角色',
);

const cleanedStPayload = buildStNaiPayload({
    prompt: 'indoor（室内）',
    negative: 'watermark（水印）',
    characters: [{ prompt: '1boy（男孩）, jacket(夹克)', uc: 'deformed（畸形）' }],
    seed: 2,
});
assert(
    cleanedStPayload.prompt === 'indoor, 1boy, jacket'
    && cleanedStPayload.negative_prompt === 'watermark, deformed',
    'buildStNaiPayload 同步清洗中文翻译注释',
);

if (failures > 0) {
    console.error(`\n❌ 总计失败: ${failures}`);
    process.exit(1);
}
console.log('\n🎉 M1 全部验证通过！');
