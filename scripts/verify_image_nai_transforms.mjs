// NAI Director Tools（表情差分）请求体与 URL 构造回归验证
// 运行：node scripts/verify_image_nai_transforms.mjs

import {
    NAI_EMOTIONS,
    NAI_EMOTION_VALUES,
    NAI_EMOTION_LEVELS,
    buildNaiAugmentUrl,
    buildStCorsProxyUrlForUrl,
    stripImageDataUrl,
    buildNaiAugmentEmotionPayload,
} from '../src/services/image/naiDirectorPayload.js';
import {
    resolveNaiInpaintingModel,
    buildNaiDirectInfillPayload,
} from '../src/services/image/naiPayload.js';

let failures = 0;
function assert(cond, msg) {
    if (cond) {
        console.log('✅ PASS:', msg);
    } else {
        console.error('❌ FAIL:', msg);
        failures++;
    }
}

function assertThrows(fn, msg) {
    let threw = false;
    try {
        fn();
    } catch {
        threw = true;
    }
    assert(threw, msg);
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

// 1. 表情常量
assert(NAI_EMOTIONS.length === 24, 'NAI_EMOTIONS 包含 24 种官方表情');
assert(NAI_EMOTION_VALUES.includes('happy') && NAI_EMOTION_VALUES.includes('neutral'), 'NAI_EMOTION_VALUES 含 happy / neutral');
assert(NAI_EMOTION_LEVELS.length === 6 && NAI_EMOTION_LEVELS[0].value === 0 && NAI_EMOTION_LEVELS[5].value === 5, 'NAI_EMOTION_LEVELS 0~5 共 6 档');

// 2. URL 构造
assertDeepEqual(
    buildNaiAugmentUrl('https://image.novelai.net'),
    'https://image.novelai.net/ai/augment-image',
    'buildNaiAugmentUrl 默认拼接 /ai/augment-image',
);
assertDeepEqual(
    buildNaiAugmentUrl('https://example.com/ai/augment-image/'),
    'https://example.com/ai/augment-image',
    'buildNaiAugmentUrl 避免重复拼接并去尾斜杠',
);
assertDeepEqual(
    buildStCorsProxyUrlForUrl('https://image.novelai.net/ai/augment-image'),
    '/proxy/https%3A%2F%2Fimage.novelai.net%2Fai%2Faugment-image',
    'buildStCorsProxyUrlForUrl 正确编码目标 URL',
);
assertThrows(() => buildStCorsProxyUrlForUrl(''), 'buildStCorsProxyUrlForUrl 空 URL 抛错');

// 3. data URL 剥离
assert(stripImageDataUrl('data:image/png;base64,QUJD') === 'QUJD', 'stripImageDataUrl 剥离 data URL 前缀');
assert(stripImageDataUrl('QUJD') === 'QUJD', 'stripImageDataUrl 纯 base64 原样返回');

// 4. emotion 请求体
const payload = buildNaiAugmentEmotionPayload({
    image: 'data:image/png;base64,QUJD',
    width: 832,
    height: 1216,
    emotion: 'happy',
});
assertDeepEqual(payload, {
    req_type: 'emotion',
    width: 832,
    height: 1216,
    image: 'QUJD',
    prompt: 'happy;;',
    defry: 0,
}, 'buildNaiAugmentEmotionPayload 基础字段正确（无补充词时 prompt 为 happy;;）');

const withExtra = buildNaiAugmentEmotionPayload({
    image: 'QUJD',
    width: 832.4,
    height: 1215.6,
    emotion: 'Angry',
    prompt: ' blush, tears, ',
    emotionLevel: 2,
});
assertDeepEqual(withExtra, {
    req_type: 'emotion',
    width: 832,
    height: 1216,
    image: 'QUJD',
    prompt: 'angry;;blush, tears,',
    defry: 2,
}, 'buildNaiAugmentEmotionPayload 规范化表情大小写、补充词与尺寸取整');

assert(
    buildNaiAugmentEmotionPayload({ image: 'QUJD', width: 64, height: 64, emotion: 'sad', emotionLevel: 9 }).defry === 5,
    'emotionLevel 超出上限夹到 5',
);
assert(
    buildNaiAugmentEmotionPayload({ image: 'QUJD', width: 64, height: 64, emotion: 'sad', emotionLevel: -3 }).defry === 0,
    'emotionLevel 低于下限夹到 0',
);
assert(
    buildNaiAugmentEmotionPayload({ image: 'QUJD', width: 64, height: 64, emotion: 'sad', emotionLevel: 'bad' }).defry === 0,
    'emotionLevel 非数字回退 0',
);

assertThrows(
    () => buildNaiAugmentEmotionPayload({ image: 'QUJD', width: 64, height: 64, emotion: 'not-an-emotion' }),
    '不支持的 emotion 抛错',
);
assertThrows(
    () => buildNaiAugmentEmotionPayload({ image: '', width: 64, height: 64, emotion: 'happy' }),
    '缺少原图抛错',
);
assertThrows(
    () => buildNaiAugmentEmotionPayload({ image: 'QUJD', width: 0, height: 64, emotion: 'happy' }),
    '非法尺寸抛错',
);

// 5. 局部重绘模型映射与 infill 请求体
assert(
    resolveNaiInpaintingModel('nai-diffusion-4-5-full') === 'nai-diffusion-4-5-full-inpainting'
    && resolveNaiInpaintingModel('nai-diffusion-4-5-curated') === 'nai-diffusion-4-5-curated-inpainting',
    'resolveNaiInpaintingModel 映射 V4.5 Full/Curated',
);
assert(
    resolveNaiInpaintingModel('nai-diffusion-5-full') === 'nai-diffusion-5-full-inpainting'
    && resolveNaiInpaintingModel('nai-diffusion-5-curated') === 'nai-diffusion-4-5-curated-inpainting',
    'resolveNaiInpaintingModel 映射 V5 Full 并让 V5 Curated 回退 V4.5 Curated Inpainting',
);
assert(
    resolveNaiInpaintingModel('nai-diffusion-4-full') === 'nai-diffusion-4-full-inpainting'
    && resolveNaiInpaintingModel('nai-diffusion-3') === 'nai-diffusion-3-inpainting'
    && resolveNaiInpaintingModel('nai-diffusion-4-5-full-inpainting') === 'nai-diffusion-4-5-full-inpainting',
    'resolveNaiInpaintingModel 映射 V4/V3 且已带后缀不重复拼接',
);

const infill = buildNaiDirectInfillPayload({
    prompt: '1girl, smile',
    negative: 'bad hands',
    model: 'nai-diffusion-4-5-full',
    width: 832,
    height: 1216,
    seed: 12345,
    image: 'data:image/png;base64,IMG',
    mask: 'data:image/png;base64,MSK',
    strength: 0.5,
});
assert(
    infill.action === 'infill'
    && infill.model === 'nai-diffusion-4-5-full-inpainting'
    && infill.parameters.width === 832
    && infill.parameters.height === 1216,
    'buildNaiDirectInfillPayload 输出 action=infill 与映射后的 inpainting 模型',
);
assert(
    infill.parameters.image === 'IMG'
    && infill.parameters.mask === 'MSK',
    'buildNaiDirectInfillPayload 剥离底图与蒙版的 data URL 前缀',
);
assert(
    infill.parameters.strength === 0.5
    && infill.parameters.add_original_image === true
    && infill.parameters.extra_noise_seed === 12345,
    'buildNaiDirectInfillPayload 写入 strength / add_original_image / extra_noise_seed',
);
assert(
    infill.parameters.v4_prompt?.caption?.base_caption === '1girl, smile'
    && infill.parameters.v4_negative_prompt?.caption?.base_caption === 'bad hands',
    'buildNaiDirectInfillPayload 保留 V4 提示词结构',
);
assert(
    buildNaiDirectInfillPayload({ prompt: 'x', model: 'nai-diffusion-5-curated', width: 1024, height: 1024, image: 'I', mask: 'M' }).parameters.params_version === 3
    && buildNaiDirectInfillPayload({ prompt: 'x', model: 'nai-diffusion-5-full', width: 1024, height: 1024, image: 'I', mask: 'M' }).parameters.params_version === 4,
    'buildNaiDirectInfillPayload 按映射后模型输出对应 params_version',
);
assert(
    buildNaiDirectInfillPayload({ prompt: 'x', width: 64, height: 64, image: 'I', mask: 'M', strength: 9 }).parameters.strength === 1
    && buildNaiDirectInfillPayload({ prompt: 'x', width: 64, height: 64, image: 'I', mask: 'M', strength: 0 }).parameters.strength === 0.01,
    'strength 超出范围时夹紧到 0.01~1',
);
assertThrows(
    () => buildNaiDirectInfillPayload({ prompt: 'x', width: 64, height: 64, mask: 'M' }),
    '局部重绘缺少底图抛错',
);
assertThrows(
    () => buildNaiDirectInfillPayload({ prompt: 'x', width: 64, height: 64, image: 'I' }),
    '局部重绘缺少蒙版抛错',
);

if (failures > 0) {
    console.error(`\n❌ 总计失败: ${failures}`);
    process.exit(1);
}
console.log('\n🎉 NAI 表情差分请求构造全部验证通过！');
