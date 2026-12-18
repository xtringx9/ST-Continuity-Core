// src/services/image/imagePlanPromptCore.js
// 正文配图规划提示词组合与占位符展开（零 ST 依赖）。

/**
 * 构建内置默认正文配图规划系统提示词
 * @param {Object} [params]
 * @param {number} [params.maxSlots=3]
 * @param {string} [params.defaultSize='832x1216']
 * @param {string[]} [params.presetNames=[]]
 * @returns {string}
 */
export function buildDefaultImagePlanPrompt({
    maxSlots = 3,
    defaultSize = '832x1216',
    presetNames = [],
} = {}) {
    const safeMax = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.round(Number(maxSlots)) : 3;
    const presetHint = Array.isArray(presetNames) && presetNames.length > 0
        ? `可用画风预设：${presetNames.join('、')}（preset 留空用默认，写 none 不用预设）。`
        : 'preset 可留空（使用用户默认预设）或写 none（不用预设）。';

    return [
        '你是一个剧情插画分镜师。请阅读上述最新楼层正文，选取最适合配图的关键镜头（1~{{ccore_image_max_slots}} 张），仅输出 <image>...</image> 结构块，不要输出分析、思考过程或多余解释。',
        '',
        '格式示例（单人/多人）：',
        '<image>',
        '[scene|pos:正文原句摘录片段|at:after|size:{{ccore_image_default_size}}|preset:|tags:1boy, 1girl, ruins, sunlight, cinematic lighting, mid shot|neg:blurry]',
        '[char|at:B3|tags:1boy, short black hair, coat, looking at viewer, gentle smile|uc:extra fingers]',
        '[char|at:D3|tags:1girl, long silver hair, dress, holding lantern|uc:background characters]',
        '</image>',
        '',
        '格式示例（纯风景/无人）：',
        '<image>',
        '[scene|pos:正文原句摘录片段|at:after|size:1216x832|preset:|tags:no humans, scenery, rainy street, neon reflection, night, wide shot]',
        '</image>',
        '',
        '硬性要求：',
        `1. 最多输出 ${safeMax} 个 <image>...</image> 块，每块内写 1 行 [scene|...] 与 0~N 行 [char|...]。`,
        '2. pos 必须从本楼层正文中逐字摘取 8~25 字短句（用于精确挂载图片位置），at 填 after（段后）或 before（段前）。',
        '3. tags / neg / uc 全用英文 Danbooru / NovelAI 标签（逗号分隔），不要写中文；scene 写画幅内人数、环境、光影、镜头构图，char 写各自外貌、服饰、动作、表情与互动。',
        `4. 默认尺寸为 {{ccore_image_default_size}}（常用：竖图 832x1216、横图 1216x832、方图 1024x1024）。${presetHint}`,
        '5. 5×5 站位网格 at 为 A1~E5（A左 E右，1上 5下，C3居中；单人可省略）。',
    ].join('\n');
}

/**
 * 展开规划提示词中的文生图专用占位符
 * @param {string} template
 * @param {Object} [vars]
 * @returns {string}
 */
export function expandImagePlanPlaceholders(template, {
    maxSlots = 3,
    defaultSize = '832x1216',
    presetNames = [],
    charLibText = '',
} = {}) {
    if (typeof template !== 'string' || !template) return '';
    const safeMax = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.round(Number(maxSlots)) : 3;
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';
    const presetsStr = Array.isArray(presetNames) && presetNames.length > 0 ? presetNames.join(', ') : '';

    return template
        .replace(/\{\{\s*ccore_image_max_slots\s*\}\}/gi, String(safeMax))
        .replace(/\{\{\s*ccore_image_default_size\s*\}\}/gi, safeSize)
        .replace(/\{\{\s*ccore_image_presets\s*\}\}/gi, presetsStr)
        .replace(/\{\{\s*ccore_image_charlib\s*\}\}/gi, String(charLibText || ''));
}

/**
 * 组合 `promptLibraryStore` 选中条目与 `image_config.prompt.systemPrompt`
 * @param {Object} [params]
 * @returns {{ prompt: string, role: string, usedDefault: boolean }}
 */
export function resolveImagePlanningPromptCore({
    entryContent = '',
    entryRole = '',
    systemPrompt = '',
    maxSlots = 3,
    defaultSize = '832x1216',
    presetNames = [],
    charLibText = '',
} = {}) {
    const partEntry = typeof entryContent === 'string' ? entryContent.trim() : '';
    const partCustom = typeof systemPrompt === 'string' ? systemPrompt.trim() : '';

    let rawPrompt = '';
    let usedDefault = false;
    if (partEntry && partCustom) {
        rawPrompt = `${partEntry}\n\n${partCustom}`;
    } else if (partEntry) {
        rawPrompt = partEntry;
    } else if (partCustom) {
        rawPrompt = partCustom;
    } else {
        rawPrompt = buildDefaultImagePlanPrompt({ maxSlots, defaultSize, presetNames });
        usedDefault = true;
    }

    const expanded = expandImagePlanPlaceholders(rawPrompt, {
        maxSlots,
        defaultSize,
        presetNames,
        charLibText,
    });

    const role = (entryRole === 'system' || entryRole === 'assistant' || entryRole === 'user')
        ? entryRole
        : 'user';

    return {
        prompt: expanded,
        role,
        usedDefault,
    };
}
