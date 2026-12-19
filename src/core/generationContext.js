// generationContext.js
// 生成期上下文状态（F 二期「宏按楼层截断」问题 A + 三态提示词分流）。
//
// 场景1（楼层截断）：重新生成第 X 层模块时，正文给到 X 层，但宏 {{CONTINUITY_MODULE_DATA}}
//   应只读到 X-1 层（X 层的模块数据正要生成，不该作为已存在数据发给 AI）。
// 场景2（三态分流）：异步开启时，宏 {{CONTINUITY_PROMPT}}/{{CONTINUITY_ORDER}} 等需要按
//   当前生成场景区分「同步/异步跟随正文/异步单独生成」。Cc 按钮生成 after_body 模块时，
//   宏应只输出 after_body+embedded 模块；正常游玩时只输出 body 系+embedded。
//
// 用法：
//   moduleAiGenerator 在调 aiCaller 前：setGenerationContextEndFloor(truncateToMesId - 1)
//   moduleAiGenerator pipeline 生成时：setGenerationContextMode('async-alone')
//   promptGenerator 宏读取：getGenerationContextEndFloor() / getGenerationContextMode()
//   （两者为 null 表示正常上下文）
//
// 与 includeHiddenMessages 解耦：不依赖 is_system 隐藏，宏按楼层显式截断。

let generationContextEndFloor = null; // number | null
let generationContextMode = null;     // 'async-alone' | 'async-body' | null
let generationContextModuleDataAnchor = null; // number | 'latest' | 'current' | null（module_data 显式锚点，覆盖生成期截断）
let generationContextExtraRefs = [];  // [{ generatorName, mesId, versionId }]（本次生成引用的番外坐标）
let generationContextExternalRefs = []; // [{ kind:'moduleData'|'charProfile', charName, chatFile, items? }]（跨聊天/角色资料引用）
let generationContextSuppressFormalPrompt = false;
let generationContextModuleFilterNames = null;
let generationContextScopeSeq = 0;
let activeGenerationContextScopeId = 0;

/**
 * 设置生成期上下文截止楼层（含该层）。
 * 生成完成后务必调用 clearGenerationContext() 恢复。
 * @param {number|null} endFloor null=正常上下文
 */
export function setGenerationContextEndFloor(endFloor) {
    generationContextEndFloor = endFloor;
}

/**
 * 读取生成期上下文截止楼层；非生成期返回 null。
 * @returns {number|null}
 */
export function getGenerationContextEndFloor() {
    return generationContextEndFloor;
}

/**
 * 设置生成期上下文模式（三态提示词分流）。
 * 仅 Cc 按钮 pipeline 生成时设置 'async-alone'；raw 模式不走宏无需设置。
 * @param {'async-alone'|'async-body'|null} mode null=清除
 */
export function setGenerationContextMode(mode) {
    generationContextMode = mode;
}

/**
 * 读取生成期上下文模式；非生成期返回 null。
 * @returns {'async-alone'|'async-body'|null}
 */
export function getGenerationContextMode() {
    return generationContextMode;
}

/**
 * 设置生成期 module_data 锚点（弹窗生成里选择的楼层）。
 * 设置后 {{CONTINUITY_MODULE_DATA}} 取该楼层的数据，不再走生成期截断；null=不覆盖。
 * @param {number|'latest'|'current'|null} anchor
 */
export function setGenerationContextModuleDataAnchor(anchor) {
    generationContextModuleDataAnchor = anchor ?? null;
}

/**
 * 读取生成期 module_data 锚点；未设置返回 null。
 * @returns {number|'latest'|'current'|null}
 */
export function getGenerationContextModuleDataAnchor() {
    return generationContextModuleDataAnchor;
}

/** 清空本次生成收集到的番外引用坐标（每次生成开始时调用）。 */
export function resetGenerationContextExtraRefs() {
    generationContextExtraRefs = [];
}

/**
 * 记录一条番外引用坐标（{{ccore_msg_gen}} 解析成功时上报）。
 * 按 generatorName + mesId + outerSwipeId + versionId 去重（dryRun/重试会多次展开同一宏）。
 * @param {{generatorName: string, mesId: number, outerSwipeId?: number, versionId: number|string, versionIndex?: number}} ref
 */
export function addGenerationContextExtraRef(ref) {
    if (!ref || !ref.generatorName) return;
    if (!Number.isFinite(Number(ref.mesId))) return;
    const outer = Number.isFinite(Number(ref.outerSwipeId)) ? Number(ref.outerSwipeId) : null;
    const sig = `${ref.generatorName}::${ref.mesId}::${outer ?? ''}::${ref.versionId}`;
    if (generationContextExtraRefs.some(r => `${r.generatorName}::${r.mesId}::${r.outerSwipeId ?? ''}::${r.versionId}` === sig)) return;
    const entry = {
        generatorName: ref.generatorName,
        mesId: Number(ref.mesId),
        versionId: ref.versionId,
    };
    // 外层 swipe：版本列表按正文 swipe 分开，指向只在同一 swipe 分支内可解析
    if (outer !== null) entry.outerSwipeId = outer;
    // 记录时的「第几版」快照：仅用于目标版本被删后的孤儿展示，不参与定位
    if (Number.isFinite(Number(ref.versionIndex)) && Number(ref.versionIndex) > 0) {
        entry.versionIndex = Math.trunc(Number(ref.versionIndex));
    }
    generationContextExtraRefs.push(entry);
}

/**
 * 读取本次生成收集到的番外引用坐标（快照）。
 * @returns {Array<{generatorName: string, mesId: number, outerSwipeId?: number, versionId: number|string, versionIndex?: number}>}
 */
export function getGenerationContextExtraRefs() {
    return generationContextExtraRefs.map(r => ({ ...r }));
}

/** 清空本次生成收集到的外部引用（跨聊天 module_data / 角色资料）。 */
export function resetGenerationContextExternalRefs() {
    generationContextExternalRefs = [];
}

/**
 * 记录一条外部引用（moduleData / charProfile），按完整内容去重。
 * @param {{kind:string, charName?:string, chatFile?:string, items?:Array}} ref
 */
export function addGenerationContextExternalRef(ref) {
    if (!ref || typeof ref !== 'object' || !ref.kind) return;
    const sig = JSON.stringify([ref.kind, ref.charName || '', ref.chatFile || '', ref.items || null]);
    const exists = generationContextExternalRefs.some(
        r => JSON.stringify([r.kind, r.charName || '', r.chatFile || '', r.items || null]) === sig,
    );
    if (exists) return;
    const entry = {
        kind: ref.kind,
        charName: ref.charName || '',
        chatFile: ref.chatFile || '',
    };
    if (Array.isArray(ref.items) && ref.items.length) {
        entry.items = ref.items.map(item => ({ ...item }));
    }
    generationContextExternalRefs.push(entry);
}

/** 读取本次生成收集到的外部引用（快照）。 */
export function getGenerationContextExternalRefs() {
    return generationContextExternalRefs.map(r => ({
        ...r,
        ...(Array.isArray(r.items) ? { items: r.items.map(item => ({ ...item })) } : {}),
    }));
}

/** 清除生成期上下文（生成完成/失败后调用） */
export function setGenerationContextSuppressFormalPrompt(suppress) { generationContextSuppressFormalPrompt = Boolean(suppress); }
export function isGenerationContextFormalPromptSuppressed() { return generationContextSuppressFormalPrompt; }
export function setGenerationContextModuleFilterNames(names) {
    generationContextModuleFilterNames = Array.isArray(names)
        ? [...new Set(names.map(n => String(n ?? '').trim()).filter(Boolean))]
        : null;
}
export function getGenerationContextModuleFilterNames() {
    return Array.isArray(generationContextModuleFilterNames) ? [...generationContextModuleFilterNames] : null;
}
export function beginGenerationContextScope({
    endFloor = null,
    mode = null,
    moduleDataAnchor = null,
    suppressFormalPrompt = false,
    moduleFilterNames = null,
} = {}) {
    const token = ++generationContextScopeSeq;
    activeGenerationContextScopeId = token;
    setGenerationContextEndFloor(endFloor);
    setGenerationContextMode(mode);
    setGenerationContextModuleDataAnchor(moduleDataAnchor);
    setGenerationContextSuppressFormalPrompt(suppressFormalPrompt);
    setGenerationContextModuleFilterNames(moduleFilterNames);
    return token;
}

export function endGenerationContextScope(token) {
    if (!token || token !== activeGenerationContextScopeId) return;
    clearGenerationContext();
}

export function clearGenerationContext() {
    generationContextSuppressFormalPrompt = false;
    generationContextModuleFilterNames = null;
    generationContextEndFloor = null;
    generationContextMode = null;
    generationContextModuleDataAnchor = null;
    activeGenerationContextScopeId = 0;
    // ⚠️ 不清 extraRefs：并发生成时别人的 clear 会提前抹掉本批引用；
    // 每次 generate() 开始时已 reset，快照也已在发送前取走。
}
