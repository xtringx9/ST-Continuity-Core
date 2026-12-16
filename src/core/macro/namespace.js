/**
 * 命名空间宏解析 —— 带参宏的语法解析与分派（只解析语法，取数交给 promptGenerator / resolvers）
 *
 * 语法：
 *   {{ccore_module::<aspect>[::latest|current|default|<楼层>]}}
 *   {{ccore_module::data::diff::<楼层>|current|latest}}
 *   {{ccore_module::data::recent::N}}
 *   {{ccore_module::data::diff::recent::N}}
 *   {{ccore_module::data::[锚点::]pos::<位置,位置>}}   按 outputPosition 过滤数据
 *   {{ccore_module::data::[锚点::]only::<模块名,模块名>}} 按模块名取数据（可与 pos:: 组合，取交集）
 *   {{ccore_generator::<名称>[::content|refs][::<楼层>][::swipe::<外层id>][::version::<内层id>]}}
 *
 * 两种生效路径：
 *  - 新宏引擎（ctx.macros.register）：由本文件 registerNamespaceMacros() 注册，ST 组装提示词时调用；
 *  - 老宏引擎（不支持带参宏）：由 variableReplacer.expandPrompts 预展开时调用（本文件顶层自动注入解析器）。
 *
 * 约束：非法写法 / 坐标不存在一律返回空串，且不打日志（宏会出现在世界书/预设里，避免刷屏）。
 */

import { chat } from '../../../../../../../script.js';
import configManager from '../../singleton/configManager.js';
import { errorLog, debugLog } from '../../utils/logger.js';
import {
    generateFormalPrompt,
    generateModuleOrderPrompt,
    generateUsageGuide,
    generateModuleDataPrompt,
    generateModuleDataPromptAt,
    generateModuleDataPromptAtCurrent,
    generateModuleDataPromptAtDefault,
    generateModuleDataPromptRecent,
    generateChatModuleDataForFloor,
    generateSingleChatModuleData,
    MODULE_OUTPUT_POSITIONS,
} from '../../modules/promptGenerator.js';
import { setNamespaceMacroResolver, resolveMsgGen, resolveGenRefs } from '../../utils/variableReplacer.js';

/** 宏类别（新引擎文档/自动补全分组） */
const MACRO_CATEGORY = 'continuity';

/**
 * 解析 {{ccore_module::...}}。
 * @param {string[]} args 第一段为 aspect，其余为锚点/变体
 * @param {{mesId?:number}} [ctx] 生成期上下文；带 mesId 时 current/default 按目标楼层口径
 * @returns {string}
 */
function resolveModuleNamespace(args, ctx = {}) {
    const aspect = String(args[0] || '').trim().toLowerCase();
    if (aspect === 'prompt') return generateFormalPrompt();
    if (aspect === 'order') return generateModuleOrderPrompt();
    if (aspect === 'guide') return generateUsageGuide();
    if (aspect !== 'data') return '';

    const hasTarget = typeof ctx.mesId === 'number' && Number.isFinite(ctx.mesId);
    const restRaw = args.slice(1).map(s => String(s).trim());
    const rest = restRaw.map(s => s.toLowerCase());

    // 显式筛选段（可任意位置出现、可组合）：pos::<位置,...> / only::<模块名,...>
    // 先摘掉这两段，剩余段仍按原逻辑解析锚点。
    const stripSegment = (key) => {
        const idx = rest.indexOf(key);
        if (idx === -1) return null;
        const raw = String(restRaw[idx + 1] ?? '').trim();
        rest.splice(idx, 2);
        restRaw.splice(idx, 2);
        return raw;
    };
    const posRaw = stripSegment('pos');
    const onlyRaw = stripSegment('only');

    let filters = null;
    if (posRaw !== null) {
        // 位置用 snake_case（见 MODULE_OUTPUT_POSITIONS），非法/空 → 判非法写法
        const valid = posRaw.toLowerCase().split(',').map(s => s.trim()).filter(p => MODULE_OUTPUT_POSITIONS.includes(p));
        if (valid.length === 0) return '';
        filters = { ...(filters || {}), positions: valid };
    }
    if (onlyRaw !== null) {
        // 模块名保留原始大小写（匹配时按大小写不敏感），只按逗号拆分
        const valid = onlyRaw.split(',').map(s => s.trim()).filter(Boolean);
        if (valid.length === 0) return '';
        filters = { ...(filters || {}), names: valid };
    }

    if (rest.length === 0) return generateModuleDataPrompt(null, filters);
    if (rest.length === 1) {
        const a = rest[0];
        if (a === 'current') {
            // 生成期：含目标楼层自身；全局展开（世界书/预设）无目标楼层概念，退化为当前聊天末层
            return hasTarget ? generateModuleDataPromptAtCurrent(ctx.mesId, filters) : generateModuleDataPromptAt('latest', null, filters);
        }
        if (a === 'latest') return generateModuleDataPromptAt('latest', null, filters);
        if (a === 'default') {
            // 生成期：目标楼层前一楼（与无参宏原逻辑一致）；非生成期：同无参宏
            return hasTarget ? generateModuleDataPromptAtDefault(ctx.mesId, filters) : generateModuleDataPrompt(null, filters);
        }
        if (/^\d+$/.test(a)) return generateModuleDataPromptAt(Number(a), null, filters);
        return '';
    }
    if (rest[0] === 'diff') {
        if (rest[1] === 'recent') {
            const n = Number(rest[2]);
            return Number.isFinite(n) && n >= 1 ? generateSingleChatModuleData(n, null, filters) : '';
        }
        // diff::current / diff::latest 固定按 async-alone 取数（与 {{ccore_msg_module}} 同一口径）：
        // expandPrompts 在生成上下文置 async-alone 之前就展开，走 getPromptMode() 会得到 async-body → 空串。
        if (rest[1] === 'current') {
            const floor = hasTarget ? ctx.mesId : (chat?.length ? chat.length - 1 : null);
            return typeof floor === 'number' && floor >= 0 ? generateChatModuleDataForFloor(floor, 'async-alone', filters) : '';
        }
        if (rest[1] === 'latest') {
            return chat?.length ? generateChatModuleDataForFloor(chat.length - 1, 'async-alone', filters) : '';
        }
        if (/^\d+$/.test(rest[1] || '')) return generateChatModuleDataForFloor(Number(rest[1]), null, filters);
        return '';
    }
    if (rest[0] === 'recent') {
        const n = Number(rest[1]);
        return Number.isFinite(n) && n >= 1 ? generateModuleDataPromptRecent(n, null, filters) : '';
    }
    return '';
}

/**
 * 解析 {{ccore_generator::...}}。
 * 名称段支持 `current` = 本次正在生成的 generator（生成期专用，等价于 {{ccore_msg_gen}} 的取值对象）。
 * 缺省：aspect=content、楼层=ctx.mesId（无则聊天末层）、swipe/version=该坐标的激活值。
 * @param {string[]} args
 * @param {{mesId?:number, genName?:string, sourceInnerSwipeId?:number, isContinueMode?:boolean}} ctx
 * @returns {string}
 */
function resolveGeneratorNamespace(args, ctx = {}) {
    const rawName = String(args[0] || '').trim();
    // current = 当前正在生成的 generator（非生成期没有这个概念 → 空）
    const genName = rawName.toLowerCase() === 'current' ? String(ctx.genName || '').trim() : rawName;
    if (!/^[A-Za-z0-9_]+$/.test(genName)) return '';

    let aspect = 'content';
    let floor = null;
    let outerSwipeId = null;
    /** 内部版本 id（存储层原始 id，从 0 起、可能跳号）：index:: */
    let innerSwipeId = null;
    /** 界面上的「第 N 版」（从 1 起）：version::，由 resolver 换算成内部 id */
    let versionIndex = null;

    for (let i = 1; i < args.length; i++) {
        const seg = String(args[i]).trim().toLowerCase();
        if (seg === 'content' || seg === 'refs') {
            aspect = seg;
        } else if (seg === 'swipe' || seg === 'version' || seg === 'index') {
            const next = String(args[i + 1] ?? '').trim();
            if (!/^\d+$/.test(next)) return '';
            if (seg === 'swipe') outerSwipeId = Number(next);
            else if (seg === 'index') innerSwipeId = Number(next);
            else versionIndex = Number(next);
            i++;
        } else if (/^\d+$/.test(seg)) {
            // 裸数字只表示楼层，且只能出现一次。
            // 写 `::460::2` 这种第二个数字有多义（楼层？版本？），直接判非法，不做静默覆盖。
            if (floor !== null) return '';
            floor = Number(seg);
        } else {
            return '';
        }
    }

    const targetFloor = floor === null
        ? (typeof ctx.mesId === 'number' && Number.isFinite(ctx.mesId) ? ctx.mesId : (chat?.length ? chat.length - 1 : 0))
        : floor;
    if (!(targetFloor >= 0)) return '';
    if (!chat?.[targetFloor]) {
        // 区分「楼层越界」和「该层没内容」：两者都是空串，但排查方向完全不同
        debugLog(`[Macro]ccore_generator(${genName}): 楼层 ${targetFloor} 不存在（聊天共 ${chat?.length ?? 0} 条，索引 0~${(chat?.length ?? 1) - 1}）`);
        return '';
    }

    const opts = {
        currentGenName: ctx.genName || '',
        sourceInnerSwipeId: ctx.sourceInnerSwipeId,
        isContinueMode: ctx.isContinueMode === true,
        outerSwipeId,
        innerSwipeId,
        versionIndex,
        // 本次弹窗里手动选的引用坐标：{{ccore_generator::current::refs}} 优先用它（与 {{ccore_gen_refs}} 同源）
        genRefSelections: ctx.genRefSelections,
        // 引用包裹文本（取自本次生效的提示词条目），保证 ::refs 与 {{ccore_gen_refs}} 输出一致
        refsPrefix: ctx.refsPrefix,
        refsSuffix: ctx.refsSuffix,
    };
    const value = aspect === 'refs'
        ? resolveGenRefs(targetFloor, genName, opts)
        : resolveMsgGen(targetFloor, genName, opts);
    debugLog(`[Macro]ccore_generator: ${genName} 楼层 ${targetFloor}`
        + ` swipe ${outerSwipeId ?? 'auto'} index ${innerSwipeId ?? 'auto'} version ${versionIndex ?? '-'}`
        + ` → ${(value || '').length} 字符`);
    return value;
}

/**
 * 命名空间宏统一入口（新引擎处理器 / variableReplacer 预展开共用）。
 * @param {'module'|'generator'} ns
 * @param {string[]} args
 * @param {Object} [ctx]
 * @returns {string} 非法写法或坐标不存在时返回空串
 */
export function resolveNamespaceMacro(ns, args, ctx = {}) {
    try {
        if (!configManager.isExtensionEnabled()) return '';
        if (!Array.isArray(args) || args.length === 0) return '';
        if (ns === 'module') return resolveModuleNamespace(args, ctx);
        if (ns === 'generator') return resolveGeneratorNamespace(args, ctx);
        return '';
    } catch (error) {
        errorLog(`[Macro]命名空间宏: ${ns} 展开失败`, error);
        return '';
    }
}

/**
 * 注册命名空间宏（仅新宏引擎支持带参宏；老宏引擎走 variableReplacer 预展开）。
 * @param {Object} context getContext() 返回值
 * @returns {boolean} 是否注册
 */
export function registerNamespaceMacros(context) {
    if (!context?.powerUserSettings?.experimental_macro_engine || typeof context.macros?.register !== 'function') {
        return false;
    }
    // 路径式参数（ccore_module::data::diff::recent::3）按 list 收：不定长且不触发参数数量告警。
    // ⚠️ 必须写 `list: true`，不能写 `{ min: 0, max: null }`：
    //    ST 的 buildMacroDefFromOptions 校验 `typeof max !== 'number'` 会抛错（null 是 object），
    //    整个注册直接失败 → 宏在新引擎下压根不存在（表现为原文残留或空）。
    const moduleDef = context.macros.register('ccore_module', {
        category: MACRO_CATEGORY,
        description: '模块提示词命名空间宏：ccore_module::prompt|order|guide|data[::latest|current|default|<楼层>|diff::X|recent::N|diff::recent::N][::pos::body,after_body,...][::only::模块名,...]',
        list: true,
        handler: ({ args }) => resolveNamespaceMacro('module', args),
    });
    const generatorDef = context.macros.register('ccore_generator', {
        category: MACRO_CATEGORY,
        description: '生成内容命名空间宏：ccore_generator::<名称|current>[::content|refs][::<楼层>][::swipe::<id>][::version::<N>][::index::<N>]',
        list: true,
        handler: ({ args }) => resolveNamespaceMacro('generator', args),
    });
    // register 内部 catch 掉异常后返回 null → 这里必须检查，否则注册失败会完全静默
    if (!moduleDef || !generatorDef) {
        errorLog('[Macro]命名空间宏注册失败：ccore_module/ccore_generator 未生效（检查 register 选项）');
        return false;
    }
    return true;
}

// 自注册预展开解析器：老宏引擎下 {{ccore_module::...}} 走 variableReplacer.expandPrompts
setNamespaceMacroResolver(resolveNamespaceMacro);
