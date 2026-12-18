// src/services/image/imagePlanPromptCore.js
// 正文配图规划提示词组合与占位符展开（零 ST 依赖）。

/**
 * 构建内置默认正文配图规划系统提示词
 * @param {Object} [params]
 * @param {number} [params.maxSlots=3]
 * @param {string} [params.defaultSize='832x1216']
 * @param {string} [params.charLibText='']
 * @param {boolean} [params.includeCharLibGuide=false]
 * @returns {string}
 */
export function buildDefaultImagePlanPrompt({
    maxSlots = 3,
    defaultSize = '832x1216',
    charLibText = '',
    includeCharLibGuide = false,
} = {}) {
    const safeMax = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.round(Number(maxSlots)) : 3;

    const lines = [
        '你是一个剧情插画分镜师。请阅读上述最新楼层正文，选取最适合配图的关键镜头（1~{{ccore_image_max_slots}} 张），仅输出 <image>...</image> 结构块，不要输出分析、思考过程或多余解释。',
        '',
        '格式示例（单人/多人）：',
        '<image>',
        '[scene|pos:正文原句摘录片段|at:after|size:{{ccore_image_default_size}}|tags:1boy, 1girl, ruins, sunlight, cinematic lighting, mid shot|neg:blurry]',
        '[char|at:B3|tags:1boy, short black hair, coat, source#looking at another, gentle smile|uc:extra fingers]',
        '[char|at:D3|tags:1girl, long silver hair, dress, holding lantern, target#being looked at|uc:background characters]',
        '</image>',
        '',
        '格式示例（纯风景/无人）：',
        '<image>',
        '[scene|pos:正文原句摘录片段|at:after|size:1216x832|tags:no humans, scenery, rainy street, neon reflection, night, wide shot]',
        '</image>',
        '',
        '硬性要求：',
        `1. 最多输出 ${safeMax} 个 <image>...</image> 块，每块内写 1 行 [scene|...] 与 0~N 行 [char|...]。`,
        '2. pos 必须从本楼层正文中逐字摘取 8~25 字短句（用于精确挂载图片位置），at 填 after（段后）或 before（段前）。',
        '3. tags / neg / uc 全用英文 Danbooru / NAI V4 标签或短语（逗号分隔），不要写中文；scene 写画幅内人数、环境、光影、镜头构图，char 写各自动作、神态、当幕衣着与互动关系。',
        '4. 默认尺寸为 {{ccore_image_default_size}}；按镜头选画幅：竖图 832x1216（立绘/双人站姿/纵深），横图 1216x832（大场景/对峙/卧姿），方图 1024x1024（特写/室内对话）。',
        '5. 5×5 站位网格 at 为 A1~E5（A左 E右，1上 5下，C3居中；单人可省略）。',
        '',
        'NAI V4 / V4.5 标签速查（按需选用）：',
        '- 景别与视角：face close-up / portrait / upper body / cowboy shot / full body / wide shot / from above / from below / from behind / over-the-shoulder shot / pov。',
        '- 光影与氛围：cinematic lighting / rim lighting / dramatic shadows / warm sunlight / dappled sunlight / moonlight / depth of field / bokeh。',
        '- 多人互动：在各自 char 内用 source#动作（施动者）、target#动作（受动者）、mutual#互动（双方共同，如 mutual#holding hands / mutual#kissing）防串位。',
        '- 构图一致性：背影写 view:back；特写不入镜下身写 lower:none；闭眼/侧脸遮眼写 drop:eyes。',
    ];

    const hasCharLib = Boolean(String(charLibText || '').trim()) || includeCharLibGuide === true;
    if (hasCharLib) {
        lines.push(
            '',
            '角色库引用规则（已入库角色切勿在 tags 重复外貌）：',
            '- 若角色在下表「可用角色库目录」中，使用 `[char|ref:角色名|view:front/side/back|upper:sfw/nsfw/none|lower:sfw/nsfw/none|add:代号|drop:代号|at:C3|tags:本幕衣着、动作、表情与交互|uc:...]`。',
            '- view/upper/lower 省略默认为 front/sfw/sfw；`on:` 字段在条件命中时自动展开（闭眼或遮挡等可写 `drop:` 排除），`off:` 字段需显式 `add:` 才启用；未入库角色仍直接写完整外貌 + 动作 tags。',
            '',
            '可用角色库目录：',
            '{{ccore_image_charlib}}',
        );
    }

    return lines.join('\n');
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
    charLibText = '',
} = {}) {
    if (typeof template !== 'string' || !template) return '';
    const safeMax = Number.isFinite(Number(maxSlots)) && Number(maxSlots) > 0 ? Math.round(Number(maxSlots)) : 3;
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';

    return template
        .replace(/\{\{\s*ccore_image_max_slots\s*\}\}/gi, String(safeMax))
        .replace(/\{\{\s*ccore_image_default_size\s*\}\}/gi, safeSize)
        .replace(/\{\{\s*ccore_image_presets\s*\}\}/gi, '')
        .replace(/\{\{\s*ccore_image_charlib\s*\}\}/gi, String(charLibText || ''));
}

/**
 * 组合 `promptLibraryStore` 选中条目与默认内置规划提示词
 * @param {Object} [params]
 * @returns {{ prompt: string, role: string, usedDefault: boolean }}
 */
export function resolveImagePlanningPromptCore({
    entryContent = '',
    entryRole = '',
    systemPrompt = '',
    maxSlots = 3,
    defaultSize = '832x1216',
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
        rawPrompt = buildDefaultImagePlanPrompt({ maxSlots, defaultSize, charLibText });
        usedDefault = true;
    }

    const expanded = expandImagePlanPlaceholders(rawPrompt, {
        maxSlots,
        defaultSize,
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
