/**
 * 宏取数解析器 —— 把「宏文本 → 实际内容」的取数实现注册给 variableReplacer
 *
 * 与 registry.js / namespace.js 的分工：
 *  - registry.js：扁平宏的「名字 → 处理函数」
 *  - namespace.js：带参宏的语法解析与分派
 *  - 本文件：真正去读数据（楼层模块数据 / 已落库的生成内容 / 版本记录里的番外引用）
 *
 * 为什么用「注入」而不是直接 import：variableReplacer 被 promptGenerator 依赖，
 * 若它反过来 import promptGenerator / 存储层就会成环，故由本文件在模块加载时注册回调。
 * 导入本文件即完成注册（副作用），moduleAiGenerator 顶部有这一行。
 */

import { chat } from '../../../../../../../script.js';
import { debugLog } from '../../utils/logger.js';
import {
    generateChatModuleDataForFloor,
    generateModuleDataPromptAt,
    generateModuleDataPromptAtCurrent,
    generateModuleDataPromptAtDefault,
} from '../../modules/promptGenerator.js';
import {
    readGeneratorContent,
    readGeneratorMeta,
    getActiveGeneratorSwipe,
    getGeneratorVersionIds,
} from '../floorModuleStore.js';
import { addGenerationContextExtraRef } from '../generationContext.js';
import { applyFilters, getFiltersFor } from '../../shared/generatorContentRender.js';
import { resolveGenRefTexts, wrapRefTexts } from './references.js';
import {
    setMsgModuleResolver,
    setMsgGenResolver,
    setGenRefsResolver,
    setModuleDataAtResolver,
} from '../../utils/variableReplacer.js';

const LOG_TAG = 'MacroResolvers';

/** 宽松取整：null/undefined/空串/非数字 → null（避免 Number(null)=0 误判） */
function _toIntOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : null;
}

/**
 * 解析生成内容的取值坐标（{{ccore_msg_gen}} 与 {{ccore_generator::…}} 共用）。
 * 版本优先级：index::（内部 id，从 0 起，最精确）> version::（界面第 N 版，从 1 起）> 来源版本 > 激活版本。
 * version:: 越界不会回落到激活版本——写错序号就该是空，避免静默取到别的内容。
 * @returns {{outerSwipeId:number, innerSwipeId:number|undefined}}
 */
function _resolveGenCoords(mesId, genName, opts = {}) {
    const outerSwipeId = _toIntOrNull(opts.outerSwipeId) ?? (chat?.[mesId]?.swipe_id ?? 0);
    const sameGen = !opts.currentGenName || opts.currentGenName === genName;

    const explicitInner = _toIntOrNull(opts.innerSwipeId);
    const versionIndex = _toIntOrNull(opts.versionIndex);

    let innerSwipeId;
    if (explicitInner !== null) {
        // index::N → 直接用内部 id
        innerSwipeId = explicitInner;
    } else if (versionIndex !== null) {
        // version::N → 第 N 个版本（升序，从 1 起）；越界得 undefined，读取时自然为空
        innerSwipeId = getGeneratorVersionIds(mesId, genName, outerSwipeId)[versionIndex - 1];
    } else {
        innerSwipeId = (sameGen && typeof opts.sourceInnerSwipeId === 'number')
            ? opts.sourceInnerSwipeId
            : getActiveGeneratorSwipe(mesId, genName, outerSwipeId);
    }
    return { outerSwipeId, innerSwipeId };
}

// {{ccore_msg_module}}：指定楼层 mesId 的模块数据（管线现算，与 CONTINUITY_MSG_MODULE_X 同源）。
// 固定传 async-alone：该宏用于取「当前楼层正文后(after_body)模块数据」注入提示词。
// ⚠️ expandPrompts 在 pipeline 里、生成上下文 mode 置为 async-alone 之前即展开，
//    此刻 getPromptMode() 可能返回 async-body → 触发空返回且过滤掉 after_body，故显式指定。
setMsgModuleResolver(mesId => generateChatModuleDataForFloor(mesId, 'async-alone'));

// {{ccore_msg_gen}} / {{ccore_generator::<name>::content}}：读该楼层上该 generator 已存的正文
// （默认当前激活的内层版本；续写/番外生成时可用 sourceInnerSwipeId 指定来源版本，
//   {{ccore_generator::…}} 还可用显式 swipe/version 坐标覆盖）。
// ⚠️ 严格本层语义：该楼层没有内容就返回空，不做任何跨楼层回退（回退会让「引用」指向错的楼层）。
// 文本会应用该 generator 中「用途=过滤」的正则（mode!=='style'），样式正则不影响宏取值。
setMsgGenResolver((mesId, genName, opts = {}) => {
    if (!genName) return '';
    const sameGen = !opts.currentGenName || opts.currentGenName === genName;
    const { outerSwipeId, innerSwipeId } = _resolveGenCoords(mesId, genName, opts);
    const raw = readGeneratorContent(mesId, genName, outerSwipeId, innerSwipeId) || '';
    // 套娃番外：记录本次引用的番外坐标（生成内容 + 楼层 + 实际版本），供版本 meta 展示「指向」。
    // 只跳过「续写覆盖自身」（结果写回同一版本，记了会自指）；番外阅读器里生成新版本属于有效引用，照记。
    const isSelfOverwrite = sameGen && opts.isContinueMode === true && typeof opts.sourceInnerSwipeId === 'number';
    if (!isSelfOverwrite && raw) {
        // 「第几版」快照（仅用于目标版本被删后的孤儿展示；定位始终按 versionId）
        const ids = getGeneratorVersionIds(mesId, genName, outerSwipeId);
        const versionIndex = ids.indexOf(Number(innerSwipeId)) + 1 || undefined;
        addGenerationContextExtraRef({ generatorName: genName, mesId, outerSwipeId, versionId: innerSwipeId, versionIndex });
        debugLog(LOG_TAG, `记录番外引用：${genName} 楼层 ${mesId} 版本 ${innerSwipeId}`);
    } else if (!raw) {
        debugLog(LOG_TAG, `{{ccore_msg_gen}}(${genName}) 楼层 ${mesId} 无内容，不记录引用`);
    }
    const filtered = applyFilters(raw, getFiltersFor(genName), 'filter');
    if (filtered !== raw) {
        debugLog(LOG_TAG, `{{ccore_msg_gen}} 过滤生效（${genName} 楼层 ${mesId} 版本 ${innerSwipeId}：${raw.length}→${filtered.length} 字符）`);
    }
    return filtered;
});

// {{ccore_generator::<name>::refs}}：取「引用正文」。
// 两种来源，优先本次选择：
//  ① 当前生成器 + 本次弹窗选了引用（opts.genRefSelections）→ 与 {{ccore_gen_refs}} 同源，按选择逐条取；
//  ② 其他情况 → 读该楼层该版本 meta 里记录过的引用（历史「指向」）。
// 严格本层：该楼层没有内容就返回空，不做跨楼层回退。
setGenRefsResolver((mesId, genName, opts = {}) => {
    if (!genName) return '';

    const picks = Array.isArray(opts.genRefSelections) ? opts.genRefSelections : null;
    const isCurrentGen = !!opts.currentGenName && opts.currentGenName === genName;
    if (isCurrentGen && picks && picks.length > 0) {
        // resolveGenRefTexts 自带坐标归一与 extraRef 记录（同 sig 会去重，重复调用安全）
        // 包裹规则与 {{ccore_gen_refs}} 一致：refsPrefix 后换行、refsSuffix 前换行
        const picked = resolveGenRefTexts(mesId, genName, picks, opts.sourceInnerSwipeId);
        return wrapRefTexts(picked, opts.refsPrefix, opts.refsSuffix).join('\n\n');
    }

    const { outerSwipeId, innerSwipeId } = _resolveGenCoords(mesId, genName, opts);
    const meta = readGeneratorMeta(mesId, genName, outerSwipeId, innerSwipeId);
    const refs = Array.isArray(meta?.refs) ? meta.refs : [];
    const texts = [];
    for (const ref of refs) {
        if (!ref || typeof ref !== 'object' || !ref.generatorName) continue;
        const refFloor = _toIntOrNull(ref.mesId) ?? mesId;
        const refOuter = _toIntOrNull(ref.outerSwipeId) ?? (chat?.[refFloor]?.swipe_id ?? 0);
        const refVersion = _toIntOrNull(ref.versionId)
            ?? getActiveGeneratorSwipe(refFloor, ref.generatorName, refOuter);
        const raw = readGeneratorContent(refFloor, ref.generatorName, refOuter, refVersion) || '';
        if (!raw) continue;
        texts.push(applyFilters(raw, getFiltersFor(ref.generatorName), 'filter'));
    }
    // 包裹规则与上面第 ① 种来源一致（避免同一宏因数据来源不同而格式不同）
    return wrapRefTexts(texts, opts.refsPrefix, opts.refsSuffix).join('\n\n');
});

// {{CONTINUITY_MODULE_DATA::...}} / {{ccore_module::data::... 的锚点部分}}
// 带参写法由 variableReplacer 预展开；无参写法交回 ST 用注册的宏按原逻辑展开。
setModuleDataAtResolver((anchor, ctx = {}) => {
    if (anchor === 'current') return generateModuleDataPromptAtCurrent(ctx.mesId);
    if (anchor === 'default') return generateModuleDataPromptAtDefault(ctx.mesId);
    return generateModuleDataPromptAt(anchor);
});
