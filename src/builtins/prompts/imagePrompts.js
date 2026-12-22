// src/builtins/prompts/imagePrompts.js
// 配图域内置默认提示词文本与标签常量（零 ST 依赖，无外部服务导入）。

export const DEFAULT_SUPPLEMENT_IMAGE_PROMPT_LABEL = '补充配图';
export const DEFAULT_SLOT_EDIT_PROMPT_LABEL = '槽位修改默认提示词';

export const DEFAULT_CHAR_AI_PROMPT_LABEL = '角色库默认提示词';
export const DEFAULT_CHAR_OUTFIT_COMBO_PROMPT_LABEL = '角色与服装联合生成';
export const LEGACY_CHAR_AI_PROMPT_LABELS = Object.freeze(['角色库AI建卡与改字段']);

export const DEFAULT_OUTFIT_AI_PROMPT_LABEL = '服装库默认提示词';
export const LEGACY_OUTFIT_AI_PROMPT_LABELS = Object.freeze(['服装库AI建卡与改字段']);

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
 * 默认的「角色库AI建卡与改字段」提示词模板（默认放入「生图」提示词组）
 * @returns {string}
 */
export function buildDefaultCharacterAiPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的角色视觉设定整理助手。',
        '请根据下方「可用字段 Schema」「当前角色状态」与「用户需求 / 角色资料」，将外貌、服饰、隐私与负面特征精确拆分到对应字段中。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 知名作品角色精简原则：若该角色是 NovelAI 可通过 Danbooru 角色标签直接识别的知名动漫/游戏/作品角色，优先填写 `canon`（官方角色名与作品名 Tag）和 `gender`，其他外貌字段尽量精简——避免重复堆砌 `canon` 已隐含的常规外貌细节，仅保留最具辨识度、易出错或与原作设定存在差异的补充/覆写特征。',
        '3. 职责隔离：',
        '   - 发型拆分：主发色与整体发型（长度、扎法）写入 `hair`，刘海与前发/鬓发单独写入 `bangs`（仅正面/侧面命中），后脑发尾与背面发饰写入 `head_back`；',
        '   - 头部五官/发型特征勿写入躯干或服装字段；',
        '   - 身体体型与皮肤细节勿混入服装字段；',
        '   - 仅背面可见的特征（如后脑发饰、背部疤痕/纹身、背影隐私）放入对应背面字段；',
        '   - 易串味或需要屏蔽的元素（如短发角色排斥 `long hair`）写入负面字段 `uc`。',
        '4. 增量与变体意识：若当前角色已有字段或继承自基底角色，仅输出需要新增或修改的字段；无需改变或继承即可的字段不要重复输出。',
        '5. 分组由用户手动管理：不要在 `[char_meta|...]` 中输出 `group` 字段。',
        '6. 若无法从资料确定某字段内容且用户未要求编造，可省略该行。',
        '',
        '【严格输出格式（每个角色用 <ccore_character>...</ccore_character> 包裹；可一次输出多个角色块，若需附带服装也可用 <ccore_outfit>...</ccore_outfit> 混合输出；不要输出多余寒暄或 JSON）】',
        '<ccore_character>',
        '[char_meta|name:角色名|aliases:别名1,别名2|notes:一句话说明本次改动]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2, tag3]',
        '</ccore_character>',
        '（注：若仅想在原有字段基础上补充标签，可将 `mode:replace` 改为 `mode:append`；`tags:` 必须放在每行最后一列。）',
        '',
        '【可用字段 Schema】',
        '{{ccore_image::char_schema}}',
        '',
        '【当前角色状态】',
        '{{ccore_image::char_current}}',
        '',
        '【用户需求 / 角色参考资料】',
        '{{ccore_image::char_request}}',
    ].join('\n');
}

/**
 * 默认的「角色与服装联合生成」提示词模板（一次输出多个 <ccore_character> 与多个 <ccore_outfit>）
 * @returns {string}
 */
export function buildDefaultCharOutfitComboPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的角色与服装联合拆解助手。',
        '请根据下方「角色字段 Schema」「服装字段 Schema」与「用户需求 / 参考资料」，**一次性提取资料中出现的全部角色与全部服装**，并严格分离角色身体外貌与衣物配饰。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 角色与服装职责隔离：',
        '   - `<ccore_character>` 仅放角色本体特征（作品/官方名 `canon`、性别、发色发型 `hair`、刘海 `bangs`、后发/背饰 `head_back`、瞳色、体型、肤色、固定胎记/疤痕等）；**严禁**混入衣物、制服、鞋袜、可摘配饰。',
        '   - `<ccore_outfit>` 仅放衣物与配饰（官方制服名 `canon`、头饰 `headwear`、上装 `upper`、背面结构 `back_upper`、下装鞋袜 `lower`、背面下装 `back_lower`、独立配饰 `accessories`、负面 `uc`）；**严禁**混入发色、瞳色、性别、体型。',
        '3. 知名作品精简原则：若角色/制服可由 Danbooru 专有 Tag 直接识别，优先填入各自 `canon` 字段，其他字段只保留最具辨识度或易错的补充细节。',
        '4. 分组由用户手动管理：不要输出 `group` 字段；若资料含多名角色或多套服装，请按顺序全部输出，不要遗漏。',
        '',
        '【严格输出格式（不要输出多余寒暄、解释或 JSON）】',
        '<ccore_character>',
        '[char_meta|name:角色名|aliases:别名1,别名2|notes:可选说明]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2]',
        '</ccore_character>',
        '',
        '<ccore_outfit>',
        '[outfit_meta|name:服装名|aliases:别名1,别名2|notes:可选说明]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2]',
        '</ccore_outfit>',
        '',
        '【角色字段 Schema】',
        '{{ccore_image::char_schema}}',
        '',
        '【服装字段 Schema】',
        '{{ccore_image::outfit_schema}}',
        '',
        '【用户需求 / 参考资料】',
        '{{ccore_image::char_request}}',
    ].join('\n');
}

/**
 * 默认的「服装库AI建卡与改字段」提示词模板
 * @returns {string}
 */
export function buildDefaultOutfitAiPrompt() {
    return [
        '你是一名精通 NovelAI V4/V4.5 与 Danbooru 标签体系的服装拆解整理助手。',
        '请根据下方「服装字段 Schema」「当前服装状态」与「用户需求 / 参考资料」，将整套服装拆解到对应字段中。',
        '',
        '【核心规则】',
        '1. 标签语言：所有字段值必须使用英文 Danbooru / NovelAI 标签并用英文逗号 `, ` 分隔（可按需使用 NAI 权重语法如 `1.1::tag::`），禁止输出自然语言长句、换行或编号。',
        '2. 职责隔离：',
        '   - 不要写入角色本身的外貌特征（如发色、瞳色、体型、性别）；',
        '   - 若属知名作品制服或角色专属服装，将官方/Danbooru 专有服装或作品 Tag 填入 `canon`（普通日常/原创服装留空）；',
        '   - 帽子、发带、头饰等放 `headwear`；',
        '   - 上衣/外套/领结放 `upper`；仅背面可见的上衣结构（如水手服后领、露背拉链）放 `back_upper`；',
        '   - 裙裤/腿袜/鞋靴放 `lower`；仅背面可见的下装特征放 `back_lower`；',
        '   - 包、围巾、首饰、手套等可独立配饰放 `accessories`；',
        '   - 易误生成的相反服饰词（如短袖填 `long sleeves`）放入负面字段 `uc`。',
        '3. 增量意识：修改已有服装时，仅输出需要新增或修改的字段；无需改变的字段不要重复输出。',
        '4. 分组由用户手动管理：不要在 `[outfit_meta|...]` 中输出 `group` 字段。',
        '5. 若背面与正面视觉完全一致且用户未要求补充背面细节，可省略 `back_upper` / `back_lower`（渲染时会自动回退复用正面）。',
        '',
        '【严格输出格式（每套服装用 <ccore_outfit>...</ccore_outfit> 包裹；可一次输出多套服装块，若需附带角色也可用 <ccore_character>...</ccore_character> 混合输出；不要输出多余寒暄或 JSON）】',
        '<ccore_outfit>',
        '[outfit_meta|name:服装名|aliases:别名1,别名2|notes:一句话说明本次改动]',
        '[field|id:字段id|mode:replace|tags:tag1, tag2, tag3]',
        '</ccore_outfit>',
        '（注：若仅想在原有字段基础上补充标签，可将 `mode:replace` 改为 `mode:append`；`tags:` 必须放在每行最后一列。）',
        '',
        '【服装字段 Schema】',
        '{{ccore_image::outfit_schema}}',
        '',
        '【当前服装状态】',
        '{{ccore_image::outfit_current}}',
        '',
        '【用户需求 / 参考资料】',
        '{{ccore_image::outfit_request}}',
    ].join('\n');
}
