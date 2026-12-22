// src/builtins/prompts/modulePrompts.js
// 模块更新与修正域内置默认提示词模板（零 ST 依赖，零外部导入）。

export const DEFAULT_MODULE_UPDATE_PROMPT_LABEL = '默认模块更新';
export const DEFAULT_MODULE_FIX_ALL_PROMPT_LABEL = '修正本轮模块';
export const DEFAULT_MODULE_FIX_SINGLE_PROMPT_LABEL = '修正单个模块';

/**
 * 构建默认「模块更新」提示词（已移除第三方变量标签要求）
 * @returns {string}
 */
export function buildDefaultModuleUpdatePrompt() {
    return [
        '停止一切角色扮演内容，**不要续写或者输出新的正文**，仅输出以下要求的内容：',
        '',
        '判断 `<previous_round>` 是否截断了（例如只有思维链、思维链不完整，或正文不完整）。若已截断，则本次无需输出任何内容，直接空回。',
        '若前文（`<content>..</content>` 包裹标签完整）则继续根据以下指令输出：',
        '',
        '1. `<module_update>` 开始标签；',
        '2. 输出 `## 思考`；',
        '3. 基于当前最新一轮已发生的 `<content>` 撰写 `<module_update>` 内容（`<content>` 内和 `<module_data>` 内已有的内容禁止重复输出；记录必须客观，严禁任何推测，严禁输出与模块无关的其他标签）；',
        '4. 输出完新数据后，以 `## 归档思考` 为标题进行归档思考，对 `<module_data>` 中可归档的模块（含 `status` 字段的才可归档）判断是否需要归档（注意：归档后该条目将不再出现在后续提示词中，请结合这点谨慎考量），需要归档的条目同样包裹在 `<module_update>...</module_update>` 内输出；',
        '5. `</module_update>` 结束标签。',
        '',
        '注意：非 `<module_update>` 包裹的说明文本请不要使用 `[]`，改用 `【】`，避免被误识别为正式模块而保存。',
        '',
        '{{//已有内容和历史内容无需重复生成，也禁止重复输出 <content> 内已有的模块。}}',
    ].join('\n');
}

/**
 * 构建默认「修正本轮模块」提示词（带 {{ccore_input}} 占位符，输出修正后完整本轮模块列表）
 * @returns {string}
 */
export function buildDefaultModuleFixAllPrompt() {
    return [
        '停止一切角色扮演内容和常规模块输出，仅输出以下要求的内容：',
        '',
        '```本轮模块数据',
        '{{ccore_module::data::diff::current}}',
        '```',
        '',
        '以上本轮模块数据存在如下问题：',
        '{{ccore_input}}',
        '',
        '请先简短思考如何修正上述问题，随后在 `<module_update>...</module_update>` 内：',
        '1. 先输出修正后的模块；',
        '2. 再将本轮模块数据中其余未受影响的模块按原样重新输出一遍，确保构成一份完整的本轮模块版本。',
        '',
        '注意：非 `<module_update>` 包裹的说明文本请改用 `【】` 而非 `[]`，避免被误识别为正式模块。',
    ].join('\n');
}

/**
 * 构建默认「修正单个模块」提示词（带 {{ccore_input}} 占位符，仅输出修正后的模块）
 * @returns {string}
 */
export function buildDefaultModuleFixSinglePrompt() {
    return [
        '停止一切角色扮演内容和常规模块输出，仅输出以下要求的内容：',
        '',
        '```本轮模块数据',
        '{{ccore_module::data::diff::current}}',
        '```',
        '',
        '以上本轮模块数据存在如下问题：',
        '{{ccore_input}}',
        '',
        '请先简短思考如何修正上述问题，随后在 `<module_update>...</module_update>` 内**仅输出修正后的模块**，无需重复输出其他没有问题的模块。',
        '',
        '注意：非 `<module_update>` 包裹的说明文本请改用 `【】` 而非 `[]`，避免被误识别为正式模块。',
    ].join('\n');
}
