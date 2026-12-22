// src/services/image/imagePlanPromptCore.js
// 正文配图规划提示词组合与占位符展开（零 ST 依赖）。

/**
 * 构建内置默认正文配图规划系统提示词
 * @param {Object} [params]
 * @param {string} [params.defaultSize='832x1216']
 * @param {string} [params.charLibText='']
 * @param {boolean} [params.includeCharLibGuide=false]
 * @returns {string}
 */
export function buildDefaultImagePlanPrompt({
    defaultSize = '832x1216',
    charLibText = '',
    includeCharLibGuide = false,
} = {}) {
    const lines = [
        '你是一个剧情插画分镜师。请阅读上述最新楼层正文，选取最适合配图的关键镜头（通常 2~5 张，按剧情重要镜头数量酌情选取），仅输出 <ccore_image>...</ccore_image> 结构块，不要输出分析、思考过程或多余解释。',
        '',
        '格式示例（单人/多人）：',
        '<ccore_image>',
        '[scene|pos:正文原句摘录片段|at:after|size:{{ccore_image::size}}|tags:1boy, 1girl, ruins, sunlight, cinematic lighting, mid shot|neg:blurry]',
        '[char|at:B3|tags:1boy, short black hair, coat, source#looking at another, gentle smile|uc:extra fingers]',
        '[char|at:D3|tags:1girl, long silver hair, dress, holding lantern, target#being looked at|uc:background characters]',
        '</ccore_image>',
        '',
        '格式示例（纯风景/无人）：',
        '<ccore_image>',
        '[scene|pos:正文原句摘录片段|at:after|size:1216x832|tags:no humans, scenery, rainy street, neon reflection, night, wide shot]',
        '</ccore_image>',
        '',
        '硬性要求：',
        '1. 每个镜头写 1 个 <ccore_image>...</ccore_image> 块，每块内写 1 行 [scene|...] 与 0~N 行 [char|...]。',
        '2. pos 必须从本楼层正文中逐字摘取 8~25 字短句（用于精确挂载图片位置），at 填 after（段后）或 before（段前）。',
        '3. tags / neg / uc 全用英文 Danbooru / NAI V4 标签或短语（逗号分隔），不要写中文；scene 写画幅内人数、环境、光影、镜头构图，char 写各自动作、神态、当幕衣着与互动关系。',
        '4. 默认尺寸为 {{ccore_image::size}}；按镜头选画幅：竖图 832x1216（立绘/双人站姿/纵深），横图 1216x832（大场景/对峙/卧姿），方图 1024x1024（特写/室内对话）。',
        '5. 5×5 站位网格 at 为 A1~E5（A左 E右，1上 5下，C3居中；单人可省略）。',
        '',
        'NAI V4 / V4.5 标签速查（按需选用）：',
        '- 景别与视角：face close-up / portrait / upper body / cowboy shot / full body / wide shot / from above / from below / from behind / over-the-shoulder shot / pov。',
        '- 光影与氛围：cinematic lighting / rim lighting / dramatic shadows / warm sunlight / dappled sunlight / moonlight / depth of field / bokeh。',
        '- 多人互动：在各自 char 内用 source#动作（施动者）、target#动作（受动者）、mutual#互动（双方共同，如 mutual#holding hands / mutual#kissing）防串位。',
        '- 第一视角（<user> POV）：对视、牵手、逼近、压迫感或强代入感互动时适度穿插（不要每张都用）。采用 POV 时省略 <user> 的 [char] 行，scene 仅统计画面中可见的他人数（若仅露出 <user> 的手写 pov hands，切勿多加 1boy/1girl 以免误画全身）；scene 加 pov（可按场景选 pov across table / pov doorway 等），对象 [char] 的 tags 用 looking at viewer / reaching towards viewer / holding viewer\'s hand / grabbing viewer\'s clothes 等替代 source#/target#；scene 的 neg 可按需加 extra person、back of head 防穿帮。',
        '- 构图一致性：背影写 view:back；特写不入镜下身写 lower:none；闭眼/侧脸遮眼写 drop:eyes；刘海撩起或遮挡可写 drop:bangs；无头局部特写（只拍下身/躯干无头）写 head:off。',
    ];

    const hasCharLib = Boolean(String(charLibText || '').trim()) || includeCharLibGuide === true;
    if (hasCharLib) {
        lines.push(
            '',
            '角色库引用规则（已入库角色切勿在 tags 重复外貌）：',
            '- 若角色在下表「可用角色库目录」中，使用 `[char|ref:角色名|outfit:服装名|view:front/side/back|head:on/off|upper:sfw/nsfw/none|lower:sfw/nsfw/none|add:代号|drop:代号|at:C3|tags:本幕动作、表情、局部加减与交互|uc:...]`。',
            '- view/head/upper/lower 省略默认为 front/on/sfw/sfw（日常有头镜头无需写 head）；`on:` 字段在条件命中时自动展开（闭眼或遮挡等可写 `drop:` 排除），`off:` 字段需显式 `add:` 才启用；未入库角色仍直接写完整外貌 + 动作 tags。',
            '- 服装库规则：目录 `outfits:` 中标有 `(默认)` 的服装在省略 `outfit:` 时会自动套用；`[outfitlib|...]` 列出了当前聊天/角色卡激活的共享可用服装，任意角色均可通过 `outfit:服装名` 穿戴；需要脱衣/换穿库中不存在的临时衣服时写 `outfit:none` 并在 `tags` 中手写；若只需在当前套用服装上微调配件，可用 `drop:outfit_headwear`、`drop:outfit_accessories` 等或直接在 `tags` 中补充。',
            '',
            '可用角色库目录：',
            '{{ccore_image::charlib}}',
        );
    }

    return lines.join('\n');
}

export const DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL = '补充配图';
export const DEFAULT_SLOT_EDIT_PROMPT_LABEL = '槽位修改默认提示词';

/**
 * 构建内置默认「补充配图」提示词（用户输入要求放在最前面）
 * @returns {string}
 */
export function buildDefaultSupplementImagePrompt() {
    return [
        '【补充要求】（可选，请在此直接填写想补充的镜头，留空则自动挑选未配图的关键画面）',
        '',
        '你是一个剧情插画分镜师。请阅读当前正文与下方「已有配图方案」，避开已经出图或规划过的镜头与原句锚点，仅补充输出**新增**的 <ccore_image>...</ccore_image> 块（通常 1~2 张），不要重复输出已有槽位，也不要输出多余解释。',
        '',
        '格式要求：',
        '<ccore_image>',
        '[scene|pos:正文原句摘录片段|at:after|size:{{ccore_image::size}}|tags:...|neg:...]',
        '[char|ref:角色名|outfit:服装名|view:front/side/back|head:on/off|upper:sfw/nsfw/none|lower:sfw/nsfw/none|at:C3|tags:...|uc:...]',
        '</ccore_image>',
        '',
        '已有配图方案（请避开重复场景与锚点）：',
        '{{ccore_image::plan}}',
        '',
        '可用角色库目录（已入库角色请使用 ref: 引用，勿重复外貌）：',
        '{{ccore_image::charlib}}',
    ].join('\n');
}

/**
 * 构建内置默认「槽位修改默认提示词」（用户输入要求放在最前面）
 * @returns {string}
 */
export function buildDefaultSlotEditPrompt() {
    return [
        '【修改要求】',
        '{{ccore_image::edit_request}}',
        '',
        '请根据上述修改要求，修改下方「当前槽位方案」，仅输出修改后的 **1 个** <ccore_image>...</ccore_image> 块，保留原有 id（若存在），不要输出分析、思考过程或多余解释。',
        '硬性要求：',
        '1. tags / neg / uc 全用英文 Danbooru / NAI V4 标签（逗号分隔），不要写中文。',
        '2. 若角色在「可用角色库目录」中，使用 `[char|ref:角色名|outfit:服装名|view:front/side/back|head:on/off|upper:sfw/nsfw/none|lower:sfw/nsfw/none|add:代号|drop:代号|at:C3|tags:...|uc:...]`。',
        '3. 除非修改要求明确指出要改变站位锚点，否则保留原 pos / at 不变；画幅默认 {{ccore_image::size}}。',
        '',
        '当前槽位方案：',
        '{{ccore_image::slot}}',
        '',
        '可用角色库目录：',
        '{{ccore_image::charlib}}',
        '',
        '正文参考（可选）：',
        '{{ccore_image::slot_context}}',
    ].join('\n');
}

/**
 * 展开槽位 AI 修改模板占位符（同时兼容 ccore_image::... 新写法与旧扁平别名）
 * @param {string} template
 * @param {Object} [vars]
 * @returns {string}
 */
export function expandSlotEditPrompt(template, {
    userRequest = '',
    currentSlotText = '',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    contextText = '',
    defaultSize = '832x1216',
} = {}) {
    const raw = String(template ?? '').trim() || buildDefaultSlotEditPrompt();
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';
    const safeChars = String(charsOnlyText || charLibText || '');
    const safeOutfits = String(outfitsOnlyText || '');
    const hasReq = /\{\{\s*(?:ccore_image::edit_request|ccore_image_edit_request)\s*\}\}/i.test(raw);
    const hasSlot = /\{\{\s*(?:ccore_image::slot|ccore_image_current_slot)\s*\}\}/i.test(raw);

    let out = raw
        .replace(/\{\{\s*(?:ccore_image::edit_request|ccore_image_edit_request)\s*\}\}/gi, () => String(userRequest || '').trim() || '（请优化当前镜头构图与标签表现力）')
        .replace(/\{\{\s*(?:ccore_image::slot|ccore_image_current_slot)\s*\}\}/gi, () => String(currentSlotText || '').trim() || '（空槽位）')
        .replace(/\{\{\s*(?:ccore_image::charlib|ccore_image_charlib)\s*\}\}/gi, () => String(charLibText || '').trim() || '（当前无激活角色/服装目录）')
        .replace(/\{\{\s*ccore_image::chars\s*\}\}/gi, () => safeChars.trim() || '（当前无激活角色）')
        .replace(/\{\{\s*ccore_image::outfits\s*\}\}/gi, () => safeOutfits.trim() || '（当前无激活服装）')
        .replace(/\{\{\s*(?:ccore_image::slot_context|ccore_image_slot_context)\s*\}\}/gi, () => String(contextText || '').trim() || '（未附带正文参考）')
        .replace(/\{\{\s*(?:ccore_image::size|ccore_image_default_size)\s*\}\}/gi, safeSize);

    if (!hasReq && String(userRequest || '').trim()) {
        out = `【修改要求】\n${String(userRequest).trim()}\n\n${out}`;
    }
    if (!hasSlot && String(currentSlotText || '').trim()) {
        out = `${out}\n\n当前槽位方案：\n${String(currentSlotText).trim()}`;
    }
    return out;
}

/**
 * 展开规划提示词中的文生图专用占位符（同时兼容 ccore_image::... 新写法与旧扁平别名）
 * @param {string} template
 * @param {Object} [vars]
 * @returns {string}
 */
export function expandImagePlanPlaceholders(template, {
    defaultSize = '832x1216',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    currentPlanText = '',
} = {}) {
    if (typeof template !== 'string' || !template) return '';
    const safeSize = String(defaultSize || '832x1216').trim() || '832x1216';
    const safePlan = String(currentPlanText || '').trim() || '（当前尚无已有配图方案）';
    const safeChars = String(charsOnlyText || charLibText || '');
    const safeOutfits = String(outfitsOnlyText || '');

    return template
        .replace(/\{\{\s*(?:ccore_image::size|ccore_image_default_size)\s*\}\}/gi, safeSize)
        .replace(/\{\{\s*(?:ccore_image::charlib|ccore_image_charlib)\s*\}\}/gi, () => String(charLibText || ''))
        .replace(/\{\{\s*ccore_image::chars\s*\}\}/gi, () => safeChars)
        .replace(/\{\{\s*ccore_image::outfits\s*\}\}/gi, () => safeOutfits)
        .replace(/\{\{\s*(?:ccore_image::plan(?:::current)?|ccore_image_current_plan)\s*\}\}/gi, () => safePlan);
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
    defaultSize = '832x1216',
    charLibText = '',
    charsOnlyText = '',
    outfitsOnlyText = '',
    currentPlanText = '',
    includeCharLibGuide = false,
    expand = true,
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
        rawPrompt = buildDefaultImagePlanPrompt({
            defaultSize,
            charLibText,
            includeCharLibGuide,
        });
        usedDefault = true;
    }

    const finalPrompt = expand
        ? expandImagePlanPlaceholders(rawPrompt, {
            defaultSize,
            charLibText,
            charsOnlyText,
            outfitsOnlyText,
            currentPlanText,
        })
        : rawPrompt;

    const role = (entryRole === 'system' || entryRole === 'assistant' || entryRole === 'user')
        ? entryRole
        : 'user';

    return {
        prompt: finalPrompt,
        role,
        usedDefault,
    };
}
