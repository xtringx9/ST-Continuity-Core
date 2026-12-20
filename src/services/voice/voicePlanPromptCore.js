// src/services/voice/voicePlanPromptCore.js
// 正文配音规划提示词组合与占位符展开（零 ST 依赖）。

export const VOICE_LANG_LABELS = Object.freeze({
    same: '与正文相同语种',
    zh: '中文',
    ja: '日文',
    en: '英文',
});

export const DEFAULT_VOICE_PROMPT_LABEL = '默认配音规划';
export const DEFAULT_OPTIMIZE_VOICE_PROMPT_LABEL = '优化配音方案';
export const DEFAULT_PRONUNCIATION_VOICE_PROMPT_LABEL = '优化生僻字与读音';

function buildTargetLangRule(langKey) {
    const langLabel = VOICE_LANG_LABELS[langKey] || VOICE_LANG_LABELS.same;
    return langKey !== 'same'
        ? `3. **跨语种配音要求（目标语种：${langLabel}）**：\`pos\` 必须严格保留正文原语言以便定位；换行后的台词体请自然翻译/本地化为**${langLabel}**并标 \`lang:${langKey}\`（保留口语助词、停顿与角色语气特征）。`
        : '3. `lang` 填 `zh` / `ja` / `en` / `auto`（与正文语种一致）。';
}

function buildNarrationRule(includeNarration) {
    return includeNarration
        ? '4. 必须提取文内**每一句**角色对话与心声/内心独白（按正文顺序，切勿遗漏）；除对话与心声外，也可摘取关键氛围旁白（`speaker:旁白`）。'
        : '4. 必须提取文内**每一句**角色对话与心声/内心独白（按正文顺序，切勿遗漏）；跳过纯环境/动作旁白。';
}

function buildVoicePromptSections({ isCrossLang = false, isTemplate = false, langRuleLine = '', narrationRuleLine = '', includeVoiceLibSection = true } = {}) {
    const ex1Body = isCrossLang
        ? '[nervous] あ、あの… [sigh] やっと帰ってきたんだね。'
        : '[nervous] 你、你终于回来了…… [sigh] 我还以为你不会来了。';
    const ex2Body = isCrossLang
        ? '[softly] <whisper>もう、どこにも行かないで。</whisper>'
        : '[softly] <whisper>别再走了，好吗。</whisper>';

    const lines = [
        '你是一个专业的有声剧/角色配音导演（适配 Fish Audio S3 Pro / S2 系列）。请阅读上述最新楼层正文，**按出现顺序提取文内每一句角色对话和心声/内心独白**，仅输出 `<ccore_voice>...</ccore_voice>` 结构块，不要输出分析、思考过程或多余解释。',
        '',
        '### 输出格式（每句台词/心声独立一个 `<ccore_voice>` 块）',
        '每块由独占一行的 `[line|...]` 属性行 + 换行台词体组成：',
        '<ccore_voice>',
        '[line|pos:你终于回来了|at:inside|speaker:角色A|emotion:nervous|tags:sigh|speed:0.95|lang:{{ccore_voice::target_lang}}]',
        ex1Body,
        '</ccore_voice>',
        '',
        '<ccore_voice>',
        '[line|pos:别再走了|at:inside|speaker:角色A|emotion:softly|tags:whisper|speed:0.92|lang:{{ccore_voice::target_lang}}]',
        ex2Body,
        '</ccore_voice>',
        '',
        '### 核心规则',
        '1. **一句一块**：**每个 `<ccore_voice>...</ccore_voice>` 内严格只放 1 句台词或心声**（1 行 `[line|...]` + 换行台词体），不要把多句塞进同一块里；也不要把台词正文塞进方括号属性行。',
        '2. **精准定位 `pos` 与 `at`**：`pos` 必须从本楼层正文中**逐字摘取对应那句台词、心声或自定义样式消息（如手机消息）本身的 6~24 字纯文字片段**，此时 `at` 推荐填 `inside`（当段/句内，直接贴在该句末尾）；仅当需要以相邻旁白段作为锚点时才填 `after`（段后）或 `before`（段前）。如果台词本身短于 6 字（如“嗯。”、“走吧。”），请连同紧邻的引导动作/主语一起摘取以保证唯一性（如 `他轻声答道：“嗯。”`）。**严禁**在 `pos` 中包含任何 Markdown 格式符号（如 `*`、`**`、`_`、`` ` ``、`~`、`>`、`#`），尤其是包围心声/斜体的 `*`（例如绝对不要写 `）*` 或 `*……*`，只摘取里面的纯文字）。',
        langRuleLine,
        narrationRuleLine,
        '5. **主角与关键台词精雕**：对照下方可用声线库（`voicelib`），**对主要角色和情绪转折/高潮台词务必用心设计表演**：善用句中情绪切换标签、成对范围标签 `<tag>...</tag>` 及合适语速（`speed` 范围 `0.5~2.0`，默认 `1.0`；沉稳/害羞/低语可 `0.90~0.95`，急躁/激动可 `1.05~1.12`）。每句建议 **1~2 个标签**，避免冲突组合（如不要同时写 `[calm] [angry]`）。',
        '6. **留意多音字与易错读名词**：仅修改送交 TTS 的台词体，**严禁改动 `pos`**；若台词中出现人名、地名、专有名词或容易读错的多音字/生僻字（尤其是全汉字或跨语种易误读的词），可按需改写为无歧义的同音/注音写法（日语可用假名），或在 `voicelib` 带有 `reading:...` 时优先采用该写法。',
        '',
        '### Fish Audio 控制标签速查（S3 Pro / S2 系列）',
        '- **一律使用方括号 `[...]`**（旧版圆括号 `(happy)` 已废弃，API 不会自动转换）。',
        '- **句首与句中皆可插入**：英语标签可直接混用于中/日/英台词中，实现一句话内的情绪转折与呼吸节奏（如 `I can\'t believe it [gasp] you actually did it [laugh]`、`[nervous] あ、あの… [sigh] やっぱり無理だ…。`）。',
        '- **常用 `[...]` 标签**：',
        '  - 基础情绪：`[happy]` `[sad]` `[angry]` `[excited]` `[calm]` `[nervous]` `[worried]` `[surprised]` `[shy]` `[embarrassed]` `[serious]` `[sarcastic]`',
        '  - 发声与语气：`[whisper]` `[shouting]` `[softly]` `[flatly]` `[emphasis]`',
        '  - 生理动作/音效：`[laugh]` `[chuckle]` `[sigh]` `[gasp]` `[inhale]` `[exhale]` `[pant]` `[cry]` `[sob]` `[cough]` `[yawn]`',
        '  - 停顿与节奏：`[pause]` `[hesitates]`',
        '  - 自由自然语言短语（S2 / S3 Pro）：如 `[whispers sweetly]` `[laughing nervously]`',
        '- **成对范围标签 `<tag>...</tag>`**（S3 Pro / Drama 3）：方括号会影响后续语流，如果**只想局部改变某几个词的发声状态**，可用成对标签精准包裹，如 `<whisper>别告诉他。</whisper>`、`<soft>……</soft>`、`<emphasis>绝对</emphasis>`。',
        '- 标签同步提示：`emotion` / `tags` 属性填写该句主情绪与副语言标签（无则可略），台词体内可直接保留内联 `[...]` 与 `<tag>...</tag>`。',
    ];

    if (includeVoiceLibSection || isTemplate) {
        lines.push(
            '',
            '可用声线库目录（`speaker` 请优先使用下方 `name`；若条目带有 `reading:...`，台词体内读到该角色名时请优先采用 `reading` 给出的读音/音素写法，但严禁改动 `pos`；未出现在目录中的角色仍可按原名标注，系统仅会为已配好声线的角色调用 TTS）：',
            '{{ccore_voice::voicelib}}',
        );
    }

    return lines.join('\n');
}

/**
 * 构建可存入提示词库的默认正文配音规划模板（动态展开目标语种、旁白规则与声线目录）
 * @returns {string}
 */
export function buildDefaultVoicePlanPromptTemplate() {
    return buildVoicePromptSections({
        isCrossLang: false,
        isTemplate: true,
        langRuleLine: '{{ccore_voice::target_lang_rule}}',
        narrationRuleLine: '{{ccore_voice::narration_rule}}',
        includeVoiceLibSection: true,
    });
}

/**
 * 构建内置默认正文配音规划提示词
 * @param {Object} [params]
 * @param {string} [params.targetLanguage='same']
 * @param {boolean} [params.includeNarration=false]
 * @param {string} [params.voiceLibText='']
 * @returns {string}
 */
export function buildDefaultVoicePlanPrompt({
    targetLanguage = 'same',
    includeNarration = false,
    voiceLibText = '',
} = {}) {
    const langKey = Object.prototype.hasOwnProperty.call(VOICE_LANG_LABELS, targetLanguage)
        ? targetLanguage
        : 'same';
    const isCrossLang = langKey !== 'same';

    return buildVoicePromptSections({
        isCrossLang,
        isTemplate: false,
        langRuleLine: buildTargetLangRule(langKey),
        narrationRuleLine: buildNarrationRule(Boolean(includeNarration)),
        includeVoiceLibSection: Boolean(String(voiceLibText || '').trim()),
    });
}

/**
 * 构建可存入提示词库的「优化配音方案」模板（保留原有 id:vN 自动衔接旧语音）
 * @returns {string}
 */
export function buildDefaultOptimizeVoicePlanPromptTemplate() {
    return [
        '【优化要求】（可选，请在此填写希望重点调整的句段/语气；留空则自动全面检查并优化当前配音方案）',
        '',
        '你是一个专业的有声剧/角色配音导演（适配 Fish Audio S3 Pro / S2 系列）。请对照最新楼层正文与下方「当前已有配音方案」，全面检查并优化输出完整的 `<ccore_voice>...</ccore_voice>` 方案，不要输出分析、思考过程或多余解释。',
        '',
        '### 优化与衔接规则',
        '1. **保留原有槽位 `id:vN`（自动衔接旧语音）**：对已有槽位进行润色、改词、修正定位或调整标签/语速时，**必须原样保留其 `id:vN` 属性**（如 `id:v1`、`id:v2`），系统会据此自动将优化后的槽位重新关联回已合成的旧语音；如果对照正文发现漏掉的台词/心声需要**新增**，请省略 `id` 或顺延新编号，切勿复用已有 `id`。',
        '2. **一句一块，全量补齐**：每个 `<ccore_voice>...</ccore_voice>` 严格只放 1 句台词或心声（独占一行 `[line|...]` + 换行台词体）；检查正文是否漏掉了对话或心声/内心独白并按正文顺序补齐。',
        '3. **修正定位 `pos` 与 `at`**：`pos` 必须从正文逐字摘取对应那句台词、心声或自定义样式消息（如手机消息）本身的 6~24 字纯文字片段，`at` 推荐填 `inside`（当段/句内）；仅当需要以相邻旁白段作锚点时才填 `after` / `before`（若台词短于 6 字请连同紧邻引导动作一起摘取）。**严禁**包含任何 Markdown 格式符号（`*`、`**`、`_`、`` ` ``、`~`、`>`、`#`，尤其是 `）*` / `*……*`）。',
        '{{ccore_voice::target_lang_rule}}',
        '{{ccore_voice::narration_rule}}',
        '6. **精雕表演与标签规范（S3 Pro / S2）**：',
        '   - 一律使用方括号 `[...]`，清除旧版圆括号 `(happy)` 与冲突组合（如不要同时写 `[calm] [angry]`）。',
        '   - 句首与句中皆可插入英文标签（情绪：`[happy]` `[sad]` `[angry]` `[excited]` `[calm]` `[nervous]` `[worried]` `[surprised]` `[shy]` `[embarrassed]` `[serious]` `[sarcastic]`；发声：`[whisper]` `[shouting]` `[softly]` `[flatly]` `[emphasis]`；生理/音效：`[laugh]` `[chuckle]` `[sigh]` `[gasp]` `[inhale]` `[exhale]` `[pant]` `[cry]` `[sob]` `[cough]` `[yawn]`；节奏：`[pause]` `[hesitates]`；自由短语如 `[whispers sweetly]`）。',
        '   - 局部发声状态优先用成对范围标签 `<tag>...</tag>`（如 `<whisper>……</whisper>`、`<soft>……</soft>`、`<emphasis>……</emphasis>`）。',
        '   - 对主要角色与关键情绪转折句合理设置 `speed`（`0.90~0.95` 沉稳/害羞/低语，`1.05~1.12` 急躁/激动，默认 `1.0`）。',
        '   - **留意多音字与易错读名词**：若台词体中出现人名、专有名词、多音字或生僻字容易读错，仅在台词体中按需改为无歧义读音写法（或采用 `voicelib` 中给出的 `reading`），**严禁改动 `pos`**。',
        '',
        '### 输出示例',
        '<ccore_voice>',
        '[line|id:v1|pos:你终于回来了|at:inside|speaker:角色A|emotion:nervous|tags:sigh|speed:0.95|lang:{{ccore_voice::target_lang}}]',
        '[nervous] あ、あの… [sigh] やっと帰ってきたんだね。',
        '</ccore_voice>',
        '',
        '### 当前已有配音方案（请保留原有 `id:vN`）',
        '{{ccore_voice::plan}}',
        '',
        '### 可用声线库目录（`speaker` 请优先使用下方 `name`；若条目含 `reading:...`，台词体内读到该角色名时优先采用该读音/音素写法，`pos` 保持原文不变）',
        '{{ccore_voice::voicelib}}',
    ].join('\n');
}

/**
 * 构建可存入提示词库的「优化生僻字与读音」模板（按需修正易错生僻字与音调，保留 id:vN 自动衔接旧语音）
 * @returns {string}
 */
export function buildDefaultPronunciationVoicePlanPromptTemplate() {
    return [
        '【读音修正要求】（可选，请在此列出需要修正读音/音调的生僻字、多音字或专有名词；留空则自动检查当前配音方案中的易错读音）',
        '',
        '你是一个专业的配音读音校对师（适配 Fish Audio S3 Pro / S2 系列）。请检查下方「当前已有配音方案」中确实容易读错的生僻字、多音字、难读词汇或同音异调词，仅做必要的读音修正后输出完整的 `<ccore_voice>...</ccore_voice>` 方案，不要输出分析、思考过程或多余解释。',
        '',
        '### 读音修正规则',
        '1. **按需修正，切勿滥改**：仅修正台词体中**确实易读错**的生僻字、多音字、难读人名或同音异调词；常规可正确朗读的汉字**无需**全部替换成假名。',
        '2. **原样保留槽位属性（自动衔接旧语音）**：必须**原样保留每条槽位的 `id:vN`、`pos`、`at`、`speaker`、`emotion`、`tags`、`speed`、`lang` 与现有表演标签**，以便系统自动将修正后的槽位衔接回已合成的旧语音；**严禁改动 `pos`**。',
        '3. **修正手段（仅作用于台词体）**：',
        '   - 对易读错的生僻汉字/难读词，可按需改写为平假名或片假名（例如通用日语词汇 `東雲 → しののめ`、`五月雨 → さみだれ`）。',
        '   - 对假名仍易错音调的同音异调词，按**短词或短语**包裹 OpenJTalk 音调标签 `<|phoneme_start|>...<|phoneme_end|>`（`0`=低，`1`=高，拨音用 `N`，促音 `っ` 用 `cl`，勿整段全包），例如：`端が` `<|phoneme_start|>ha0shi1ga1<|phoneme_end|>見えます。`、`箸が` `<|phoneme_start|>ha1shi0ga0<|phoneme_end|>見えます。`、`橋が` `<|phoneme_start|>ha0shi1ga0<|phoneme_end|>見えます。`。',
        '4. **一句一块**：保持每个 `<ccore_voice>...</ccore_voice>` 严格只放 1 句台词或心声，不要输出多余说明。',
        '',
        '### 当前已有配音方案（请原样保留 `id:vN` 与其他属性）',
        '{{ccore_voice::plan}}',
        '',
        '### 可用声线库目录（若条目含 `reading:...`，台词体内读到该角色名时优先采用该读音/音素写法，`pos` 保持原文不变）',
        '{{ccore_voice::voicelib}}',
    ].join('\n');
}

/**
 * 展开配音规划提示词模板占位符
 * @param {string} template
 * @param {{ voiceLibText?: string, targetLanguage?: string, includeNarration?: boolean, currentPlanText?: string }} [vars]
 * @returns {string}
 */
export function expandVoicePlanPlaceholders(template, vars = {}) {
    const src = String(template || '');
    const langKey = Object.prototype.hasOwnProperty.call(VOICE_LANG_LABELS, vars.targetLanguage)
        ? vars.targetLanguage
        : 'same';
    const targetLangOut = langKey === 'same' ? 'auto' : langKey;
    const safePlan = String(vars.currentPlanText || '').trim() || '（当前尚无已有配音方案）';
    return src
        .replace(/\{\{\s*ccore_voice::voicelib\s*\}\}/gi, () => String(vars.voiceLibText || ''))
        .replace(/\{\{\s*ccore_voice::target_lang_rule\s*\}\}/gi, () => buildTargetLangRule(langKey))
        .replace(/\{\{\s*ccore_voice::narration_rule\s*\}\}/gi, () => buildNarrationRule(Boolean(vars.includeNarration)))
        .replace(/\{\{\s*ccore_voice::target_lang\s*\}\}/gi, targetLangOut)
        .replace(/\{\{\s*ccore_voice::plan(?:::current)?\s*\}\}/gi, () => safePlan);
}

export const DEFAULT_VOICE_SLOT_EDIT_PROMPT_LABEL = '修改配音槽位';
export const DEFAULT_SUPPLEMENT_VOICE_PROMPT_LABEL = '补充配音';

/**
 * 构建默认「补充配音」提示词模板（对照已有方案，仅输出遗漏的新台词/心声，零 IP 角色名）
 */
export function buildDefaultSupplementVoicePlanPromptTemplate() {
    return [
        '### 任务目标',
        '你是一名专业音频导演与 TTS 提示词工程师。请对照上方正文与下方【已有配音方案】，找出正文中**遗漏未配音**的角色台词、内心独白/心声或消息内容，仅输出**新增补充**的 `<ccore_voice>` 块。',
        '',
        '### 核心原则',
        '1. **只补遗漏，绝不重复**：已经在【已有配音方案】中覆盖过的台词/心声不要再次输出，也不要改写已有槽位。',
        '2. **每块严格 1 句**：每个 `<ccore_voice>...</ccore_voice>` 内只放 1 句台词、心声或一条消息。',
        '3. **原语言精确定位**：`pos:` 必须逐字摘抄正文原语言连续片段（不包含 `*`、`_`、`` ` `` 等 Markdown 符号），不要加 `id:vN`。',
        '   - 对话/心声段落通常使用 `at:after`（或 `at:before`）；',
        '   - 无引号自定义样式消息使用 `at:inside`。',
        '4. **情绪与控制标签（Fish Audio S3 Pro 语法）**：',
        '   - 在台词句首或句中适量插入英文方括号 `[...]`（如 `[calm]`、`[sigh]`、`[chuckle]`、`[whisper]`、`[nervous]`、`[softly]`、`[pause]`）；',
        '   - 禁止旧版圆括号 `(happy)`；若仅局部改语气，可用成对范围标签 `<whisper>...</whisper>`。',
        '   - **留意多音字与易错读名词**：若新增台词中含人名、专有名词、多音字或生僻字容易读错，仅在台词体中按需改为无歧义读音写法（或采用 `voicelib` 中给出的 `reading`），**严禁改动 `pos`**。',
        '5. 仅输出 `<ccore_voice>` 代码块，不要输出额外说明、寒暄或 Markdown 围栏；若正文已无遗漏台词，直接留空或输出 `（无遗漏台词）`。',
        '',
        '### 语言与范围要求',
        '{{ccore_voice::target_lang_rule}}',
        '{{ccore_voice::narration_rule}}',
        '',
        '### 输出格式示例',
        '<ccore_voice>',
        '[line|pos:原文短定位|at:after|speaker:角色名|emotion:neutral|tags:softly|speed:1.0|lang:{{ccore_voice::target_lang}}]',
        '[softly] 需要补充的新台词内容。',
        '</ccore_voice>',
        '',
        '### 可用声线库目录（若条目含 `reading:...`，台词体内读到该角色名时优先采用）',
        '{{ccore_voice::voicelib}}',
        '',
        '### 已有配音方案（仅供查重，不要重复输出）',
        '{{ccore_voice::plan}}',
    ].join('\n');
}

/**
 * 构建默认「修改配音槽位」单槽改写提示词模板（零 IP 角色名、零 ST 依赖）
 */
export function buildDefaultVoiceSlotEditPrompt() {
    return [
        '### 修改要求（最高优先级）',
        '{{ccore_voice::request}}',
        '',
        '### 任务说明',
        '你是一名专业音频导演与 TTS 提示词工程师。请根据上方的【修改要求】，仅改写下面这**唯一 1 个**配音槽位（`<ccore_voice>` 块）。',
        '',
        '### 输出硬性规则',
        '1. **只输出 1 个** `<ccore_voice>...</ccore_voice>` 代码块，不要输出任何额外解释、寒暄、Markdown 围栏或多余槽位。',
        '2. 保留原有 `id:vN`、`pos:...` 与 `at:...` 字段不变（除非修改要求明确要求调整定位）。',
        '3. 元信息行格式：`[line|id:v1|pos:原文定位|at:after|speaker:角色名|emotion:情绪|tags:标签1,标签2|speed:1.0|lang:{{ccore_voice::lang}}]`。',
        '4. 正文台词使用 Fish Audio S3 Pro 控制码语法：',
        '   - 使用英文方括号 `[...]` 插入情绪/动作/语气标签（可置于句首或句中，如 `[sigh]`、`[chuckle]`、`[whisper]`、`[nervous]`、`[softly]`、`[pause]`、`[laughing nervously]`）。',
        '   - 禁止使用旧版圆括号 `(happy)`；若只需局部改变语气，可使用成对范围标签 `<whisper>...</whisper>`。',
        '   - 若修改要求涉及日语读音/音调纠错，可优先改写易错词为假名，必要时按短词包裹 `<|phoneme_start|>...<|phoneme_end|>`。',
        '5. `speaker` 尽量匹配下方声线库中的角色名；`speed` 控制在 `0.5`～`2.0` 之间。',
        '',
        '### 可用声线库目录',
        '{{ccore_voice::voicelib}}',
        '',
        '### 当前待改写槽位',
        '{{ccore_voice::slot}}',
        '',
        '### 楼层上下文参考（可空）',
        '{{ccore_voice::context}}',
    ].join('\n');
}

/**
 * 展开「修改配音槽位」模板占位符
 * @param {string} template
 * @param {{ userRequest?: string, currentSlotText?: string, voiceLibText?: string, contextText?: string, targetLang?: string }} [vars]
 * @returns {string}
 */
export function expandVoiceSlotEditPrompt(template, vars = {}) {
    const src = String(template || '');
    const safeReq = String(vars.userRequest || '').trim() || '（请根据上下文优化本句台词的情绪标签、语气停顿与语速）';
    const safeSlot = String(vars.currentSlotText || '').trim() || '（空槽位）';
    const safeLib = String(vars.voiceLibText || '').trim() || '（当前未配置声线库目录）';
    const safeCtx = String(vars.contextText || '').trim() || '（未附带上下文）';
    const rawLang = String(vars.targetLang || 'auto').trim().toLowerCase();
    const safeLang = ['zh', 'ja', 'en', 'auto'].includes(rawLang) ? rawLang : 'auto';

    let out = src
        .replace(/\{\{\s*ccore_voice::request\s*\}\}/gi, () => safeReq)
        .replace(/\{\{\s*ccore_voice::slot\s*\}\}/gi, () => safeSlot)
        .replace(/\{\{\s*ccore_voice::voicelib\s*\}\}/gi, () => safeLib)
        .replace(/\{\{\s*ccore_voice::context\s*\}\}/gi, () => safeCtx)
        .replace(/\{\{\s*ccore_voice::lang\s*\}\}/gi, safeLang);

    if (!/\{\{\s*ccore_voice::request\s*\}\}/i.test(src) && safeReq) {
        out = `### 修改要求（最高优先级）\n${safeReq}\n\n${out}`;
    }
    if (!/\{\{\s*ccore_voice::slot\s*\}\}/i.test(src) && safeSlot) {
        out = `${out}\n\n### 当前待改写槽位\n${safeSlot}`;
    }
    return out;
}
