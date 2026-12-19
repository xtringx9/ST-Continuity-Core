/**
 * 变量替换器 - 负责处理提示词中的变量替换
 * 统一处理 {{user}}、{{char}} 等变量的替换
 */

import { debugLog, errorLog } from './logger.js';
// ST 官方宏展开（script.js 导出，父窗口可用）
import { substituteParams } from '../../../../../../script.js';
import { getActiveCharMacroText } from '../core/charMacroStore.js';

// {{ccore_msg_module}} 宏：由 moduleAiGenerator 通过 setMsgModuleResolver 注入解析器，
// 避免 variableReplacer 反向依赖 promptGenerator（promptGenerator → variableReplacer 已存在）。
let msgModuleResolver = null;
/**
 * 注册 {{ccore_msg_module}} 宏的解析器（生成期专用，注入 generateChatModuleDataForFloor）。
 * @param {(mesId:number)=>string} fn
 */
export function setMsgModuleResolver(fn) {
    msgModuleResolver = fn;
}

// {{ccore_msg_gen}} / {{ccore_msg_gen::名称}} 宏：同样由 moduleAiGenerator 注入解析器，
// 避免 variableReplacer 反向依赖 floorModuleStore。
// 语义：取「目标楼层上该生成内容已经存下来的正文」（当前激活的内层版本；没存过 → 空串）。
let msgGenResolver = null;
/**
 * 注册 {{ccore_msg_gen}} 宏的解析器（生成期专用）。
 * @param {(mesId:number, genName:string)=>string} fn genName 为空串表示"当前正在生成的 generator 自己"
 */
export function setMsgGenResolver(fn) {
    msgGenResolver = fn;
}

// {{CONTINUITY_MODULE_DATA::...}}：仅「带参写法」由我们预展开；
// 楼层数字 / latest / current（含当前楼层）/ default（同无参宏原有逻辑）。
// 不带参的 {{CONTINUITY_MODULE_DATA}} 原样保留，交回 ST 用其注册的宏按原逻辑展开。
// 由 moduleAiGenerator 注入解析器，避免 variableReplacer 反向依赖 promptGenerator。
let moduleDataAtResolver = null;
/**
 * 注册 {{CONTINUITY_MODULE_DATA::...}} 宏的解析器（生成期专用）。
 * @param {(anchor:number|'latest'|'current'|'default', ctx:{mesId:number})=>string} fn
 */
export function setModuleDataAtResolver(fn) {
    moduleDataAtResolver = fn;
}

// 命名空间宏 {{ccore_module::...}} / {{ccore_generator::...}}：解析逻辑在 core/macro/namespace.js
// （namespace → promptGenerator，variableReplacer 不能反向依赖），此处只做预展开转发。
let namespaceMacroResolver = null;
/**
 * 注册命名空间宏解析器（namespace.js 自注册）。
 * @param {(ns:'module'|'generator', args:string[], ctx:Object)=>string} fn
 */
export function setNamespaceMacroResolver(fn) {
    namespaceMacroResolver = fn;
}

/** 取 {{ccore_msg_gen}} 的值（供宏引擎的 ccore_generator 处理器复用已注入解析器） */
export function resolveMsgGen(mesId, genName, opts = {}) {
    return msgGenResolver ? (msgGenResolver(mesId, genName, opts) || '') : '';
}

// {{ccore_generator::<name>::refs}}：取指定坐标版本「记录的引用正文」，由 moduleAiGenerator 注入。
let genRefsResolver = null;
/** @param {(mesId:number, genName:string, opts:Object)=>string} fn */
export function setGenRefsResolver(fn) {
    genRefsResolver = fn;
}

/** 取 {{ccore_generator::<name>::refs}} 的值 */
export function resolveGenRefs(mesId, genName, opts = {}) {
    return genRefsResolver ? (genRefsResolver(mesId, genName, opts) || '') : '';
}

// 导入SillyTavern的getContext函数
let getContext;
try {
    // 尝试从SillyTavern的扩展系统导入getContext函数
    const { getContext: importedGetContext } = await import('/scripts/extensions.js');
    getContext = importedGetContext;
} catch (error) {
    debugLog("变量替换器: 无法从/scripts/extensions.js导入getContext函数", error);

    // 备用方案：从全局对象获取
    getContext = () => {
        try {
            // 方法1: 尝试从全局对象获取
            if (typeof window !== 'undefined' && window.SillyTavern && window.SillyTavern.getContext) {
                return window.SillyTavern.getContext();
            }

            // 方法2: 尝试直接访问SillyTavern的上下文
            if (typeof window !== 'undefined' && window.SillyTavern && window.SillyTavern.context) {
                return window.SillyTavern.context;
            }

            // 方法3: 尝试从扩展设置获取
            if (typeof globalThis !== 'undefined' && globalThis.extension_settings && globalThis.extension_settings.getContext) {
                return globalThis.extension_settings.getContext();
            }

            return null;
        } catch (err) {
            debugLog("变量替换器: 备用getContext函数调用失败", err);
            return null;
        }
    };
}

/**
 * 获取用户和角色名称
 * 使用多种方式尝试获取用户和角色的实际名称
 * @returns {{userName: string, charName: string}} 用户和角色名称
 */
export function getUserAndCharNames() {
    try {
        debugLog("变量替换器: 开始获取用户和角色名称");

        // 方法1: 尝试从Context对象获取
        try {
            debugLog("变量替换器: 尝试使用内部getContext函数获取用户和角色名称");

            // 使用我们自己的getContext函数
            const context = getContext();
            if (context && context.name1 && context.name2) {
                debugLog("变量替换器: 通过内部getContext函数获取用户和角色名称");
                return {
                    userName: context.name1,
                    charName: context.name2
                };
            }
        } catch (contextError) {
            debugLog("变量替换器: 内部getContext函数调用失败", contextError);
        }

        // 方法2: 尝试从全局SillyTavern对象获取
        try {
            debugLog("变量替换器: 尝试从全局SillyTavern对象获取");

            if (typeof window !== 'undefined' && window.SillyTavern) {
                // 尝试从window.SillyTavern.context获取
                if (window.SillyTavern.context && window.SillyTavern.context.name1 && window.SillyTavern.context.name2) {
                    debugLog("变量替换器: 从全局SillyTavern对象获取用户和角色名称");
                    return {
                        userName: window.SillyTavern.context.name1,
                        charName: window.SillyTavern.context.name2
                    };
                }

                // 尝试直接获取name1和name2属性
                if (window.SillyTavern.name1 && window.SillyTavern.name2) {
                    debugLog("变量替换器: 从全局SillyTavern属性获取用户和角色名称");
                    return {
                        userName: window.SillyTavern.name1,
                        charName: window.SillyTavern.name2
                    };
                }
            }
        } catch (globalError) {
            debugLog("变量替换器: 全局SillyTavern对象访问失败", globalError);
        }

        // 方法3: 尝试使用SillyTavern的标准变量替换
        try {
            debugLog("变量替换器: 尝试使用SillyTavern标准变量替换");

            if (typeof window !== 'undefined' && window.SillyTavern && typeof window.SillyTavern.substituteParams === 'function') {
                // 使用SillyTavern的标准变量替换函数
                const testPrompt = "{{user}} {{char}}";
                const replaced = window.SillyTavern.substituteParams(testPrompt);

                // 解析替换后的结果
                const parts = replaced.split(' ');
                if (parts.length >= 2) {
                    const userName = parts[0] || "用户";
                    const charName = parts[1] || "角色";

                    debugLog("变量替换器: 通过SillyTavern标准变量替换获取用户和角色名称");
                    return {
                        userName,
                        charName
                    };
                }
            }
        } catch (substituteError) {
            debugLog("变量替换器: SillyTavern标准变量替换失败", substituteError);
        }

        // 方法4: 尝试使用Slash命令解析
        try {
            debugLog("变量替换器: 尝试使用Slash命令解析变量");

            // 使用executeSlashCommand方法（如果存在）
            if (typeof executeSlashCommand === 'function') {
                const userName = executeSlashCommand('/pass {{user}}');
                const charName = executeSlashCommand('/pass {{char}}');

                if (userName && charName) {
                    debugLog("变量替换器: 通过Slash命令成功获取用户和角色名称");
                    return {
                        userName: userName.trim(),
                        charName: charName.trim()
                    };
                }
            }
        } catch (slashError) {
            debugLog("变量替换器: Slash命令解析失败", slashError);
        }

        // 方法5: 最后尝试使用变量系统
        try {
            debugLog("变量替换器: 尝试使用变量系统");

            if (typeof getVariables === 'function') {
                const variables = getVariables();
                if (variables) {
                    const userName = variables.user || variables.name1 || "用户";
                    const charName = variables.char || variables.name2 || "角色";

                    debugLog("变量替换器: 通过变量系统获取用户和角色名称");
                    return {
                        userName,
                        charName
                    };
                }
            }
        } catch (varError) {
            debugLog("变量替换器: 变量系统调用失败", varError);
        }

        // 如果所有方法都失败，返回默认值
        debugLog("变量替换器: 所有方法失败，使用默认值");
        return {
            userName: "用户",
            charName: "角色"
        };

    } catch (error) {
        errorLog("变量替换器: 获取用户和角色名称失败", error);
        return {
            userName: "用户",
            charName: "角色"
        };
    }
}

/**
 * 替换提示词中的变量（改用 ST 官方宏展开 substituteParams）。
 * 2026-08-18：此前自行实现 {{user}}/{{char}} 简易替换（以为无法用 ST 宏展开），
 * 现确认 script.js 导出 substituteParams 可在父窗口调用，改用 ST 全套宏展开
 * （{{user}}/{{char}}/{{time}}/自定义宏等全部生效）。
 * @param {string} prompt 原始提示词
 * @returns {string} 替换后的提示词
 */
export function replaceVariables(prompt) {
    try {
        if (!prompt || typeof prompt !== 'string') {
            return prompt || "";
        }
        // 走 ST 官方宏展开（substituteParams 依赖 getContext，父窗口可用）
        return substituteParams(prompt);
    } catch (error) {
        errorLog("变量替换器: 替换变量失败", error);
        return prompt; // 出错时返回原始提示词
    }
}

/**
 * 通用提示词宏展开（2026-08-18 新增；2026-08-21 自有宏改名为 {{ccore_msg_module}} 并改为管线现算）：
 * 先展开「自家自定义宏」，再交给 ST 全套宏展开。
 * 自家宏：
 *   {{ccore_msg_module}}       → 指定楼层 mesId 的模块数据（经注入的解析器现算）
 *   {{ccore_msg_gen}}          → 当前正在生成的 generator 在该楼层已存的正文
 *   {{ccore_msg_gen::名称}}    → 指定 generator 在该楼层已存的正文
 *   {{ccore_module::...}}      → 模块命名空间宏（prompt/order/guide/data，支持锚点/diff/recent）
 *   {{ccore_generator::...}}   → 生成内容命名空间宏（content/refs + 楼层/swipe/version 坐标）
 * 自定义角色文本（per-chat，存 chat_metadata.ccore.charMacros，可多选项，模块与生成内容各自记住当前生效项）：
 *   选了某个选项后 {{char}} / <char> / <BOT> 先在这里被替换，ST 不再展开成角色名；未选择则原样交给 ST。
 * 未注入解析器时回退为空（保持兼容）。
 * 用于提示词组/弹窗等生成的 quietPrompt——使其既支持模块宏又支持 ST 标准宏
 * （{{user}}/{{char}}/{{time}} 等），且不依赖 ST 组装路径（组装失败自建数组时同样生效）。
 * @param {string} text 原始提示词
 * @param {number} mesId 目标楼层（宏取值对象）
 * @param {object} [options]
 * @param {string} [options.genName=''] 当前正在生成的 generator 名（{{ccore_msg_gen}} 不带参数时用它；空=不解析）
 * @param {number} [options.sourceInnerSwipeId] 生成内容宏的来源版本（续写/番外指定版本时使用；缺省=激活版本）
 * @returns {string}
 */
export function expandPrompts(text, mesId, options = {}) {
    if (!text || typeof text !== 'string') return text;
    // 1. 自家宏
    let out = text;
    if (out.includes('{{ccore_msg_module}}')) {
        try {
            let moduleData = '';
            if (msgModuleResolver) {
                moduleData = msgModuleResolver(mesId) || '';
            } else {
                debugLog('变量替换器: {{ccore_msg_module}} 解析器未注入，跳过（生成期模块宏需经 moduleAiGenerator 注册）');
            }
            out = out.split('{{ccore_msg_module}}').join(moduleData);
            debugLog(`变量替换器: {{ccore_msg_module}} → ${moduleData.length} 字符（楼层 ${mesId}）`);
        } catch (e) {
            debugLog("变量替换器: {{ccore_msg_module}} 展开失败", e);
        }
    }
    // {{ccore_msg_gen}} / {{ccore_msg_gen::名称}}：取该楼层已存的生成内容正文
    if (out.includes('{{ccore_msg_gen')) {
        try {
            const macroRe = /\{\{ccore_msg_gen(?:::\s*([A-Za-z0-9_]+))?\}\}/g;
            out = out.replace(macroRe, (_match, argName) => {
                if (!msgGenResolver) {
                    debugLog('变量替换器: {{ccore_msg_gen}} 解析器未注入，跳过（生成期需经 moduleAiGenerator 注册）');
                    return '';
                }
                const target = argName || options.genName || '';
                if (!target) {
                    debugLog('变量替换器: {{ccore_msg_gen}} 无目标 generator（既未带参数也非生成内容场景），按空串处理');
                    return '';
                }
                const value = msgGenResolver(mesId, target, {
                    currentGenName: options.genName || '',
                    sourceInnerSwipeId: options.sourceInnerSwipeId,
                    isContinueMode: options.isContinueMode === true,
                }) || '';
                debugLog(`变量替换器: {{ccore_msg_gen}}(${target}) → ${value.length} 字符（楼层 ${mesId}）`);
                return value;
            });
            // 兜底：写法不合法（如标识含空格/中文）时不要把宏原文喂给模型
            out = out.replace(/\{\{ccore_msg_gen[^}]*\}\}/g, (leftover) => {
                debugLog(`变量替换器: 未识别的宏已清空：${leftover}`);
                return '';
            });
        } catch (e) {
            debugLog("变量替换器: {{ccore_msg_gen}} 展开失败", e);
        }
    }
    // 命名空间宏：{{ccore_module::...}} / {{ccore_generator::...}} / {{ccore_image::...}}
    // 老宏引擎不支持带参宏，故这里统一预展开（新引擎也有同名宏处理器，先到先得）。
    // ⚠️ 捕获组只取 `module` / `generator` / `image`（前缀 ccore_ 写在正则字面里），
    //    resolveNamespaceMacro 认的是这一层名字。
    if (out.includes('{{ccore_module::') || out.includes('{{ccore_generator::') || out.includes('{{ccore_image::')) {
        try {
            out = out.replace(/\{\{ccore_(module|generator|image)::([^}]*)\}\}/g, (_match, ns, rawArgs) => {
                if (!namespaceMacroResolver) {
                    debugLog('变量替换器: 命名空间宏解析器未注入，清空该宏');
                    return '';
                }
                const args = String(rawArgs).split('::').map(s => s.trim()).filter(s => s !== '');
                const value = namespaceMacroResolver(ns, args, {
                    mesId,
                    genName: options.genName || '',
                    sourceInnerSwipeId: options.sourceInnerSwipeId,
                    isContinueMode: options.isContinueMode === true,
                    // 本次弹窗里手动选的引用坐标（{{ccore_generator::current::refs}} 优先用它）
                    genRefSelections: options.genRefSelections,
                    // 引用包裹文本（本次生效的提示词条目）
                    refsPrefix: options.refsPrefix,
                    refsSuffix: options.refsSuffix,
                    // 文生图/槽位编辑期上下文（可选）
                    imageMacroCtx: options.imageMacroCtx,
                }) || '';
                debugLog(`变量替换器: {{ccore_${ns}::${args.join('::')}}} → ${value.length} 字符`);
                return value;
            });
            // 兜底：写法不合法时不要把宏原文喂给模型
            out = out.replace(/\{\{(?:ccore_module|ccore_generator|ccore_image)::[^}]*\}\}/g, () => '');
        } catch (e) {
            debugLog("变量替换器: 命名空间宏展开失败", e);
        }
    }
    // {{CONTINUITY_MODULE_DATA::楼层}} / ::latest：带参写法才预展开（指定楼层取模块数据）；
    // 无参写法不碰，保持原样交给 ST 的 {{CONTINUITY_MODULE_DATA}} 宏。
    if (out.includes('{{CONTINUITY_MODULE_DATA::')) {
        try {
            out = out.replace(/\{\{CONTINUITY_MODULE_DATA::\s*([^}]*?)\s*\}\}/g, (_match, rawArg) => {
                const arg = String(rawArg || '').trim();
                let anchor;
                if (/^latest$/i.test(arg)) {
                    anchor = 'latest';
                } else if (/^current$/i.test(arg)) {
                    // 含当前楼层（目标层自身）
                    anchor = 'current';
                } else if (/^default$/i.test(arg)) {
                    // 与无参宏原有逻辑一致（目标层前一楼）
                    anchor = 'default';
                } else if (/^\d+$/.test(arg)) {
                    anchor = Number(arg);
                } else {
                    debugLog(`变量替换器: {{CONTINUITY_MODULE_DATA::${arg}}} 参数非法（仅支持楼层数字、latest、current、default），清空该宏`);
                    return '';
                }
                if (!moduleDataAtResolver) {
                    debugLog('变量替换器: {{CONTINUITY_MODULE_DATA::}} 解析器未注入，清空该宏');
                    return '';
                }
                const value = moduleDataAtResolver(anchor, { mesId }) || '';
                debugLog(`变量替换器: {{CONTINUITY_MODULE_DATA::${arg}}} → ${value.length} 字符（锚点 ${anchor}）`);
                return value;
            });
        } catch (e) {
            debugLog("变量替换器: {{CONTINUITY_MODULE_DATA::}} 展开失败", e);
        }
    }
    // 2. 自定义角色文本：当前聊天选了角色宏选项就先把 {{char}} / <char> / <BOT> 替换掉，
    //    让 ST 的宏展开阶段看不到它们（否则 ST 会把 <CHAR>/<BOT> 继续展开成角色名）。
    //    模块生成与每个 generator 各自独立记住所选角色宏（options.genName 为空 = 模块生成）。
    //    用回调返回文本，避免自定义文本里的 $& / $1 被当成替换模式。
    try {
        const customChar = getActiveCharMacroText(options.genName || 'modules');
        if (customChar) {
            out = out.replace(/\{\{char\}\}|<char>|<bot>/gi, () => customChar);
            debugLog(`变量替换器: {{char}} → 自定义文本 ${customChar.length} 字符`);
        }
    } catch (e) {
        debugLog("变量替换器: 自定义 {{char}} 展开失败", e);
    }
    // 3. ST 全套宏
    // skipStMacros=true：调用方后面还会把文本交给 ST 自己展开一次（如 generateRaw），
    // 这里跳过可避免同一批 ST 宏被展开两遍。
    if (options.skipStMacros) return out;
    try {
        return substituteParams(out);
    } catch (e) {
        errorLog("变量替换器: ST 宏展开失败", e);
        return out;
    }
}

/**
 * 批量替换多个提示词中的变量
 * @param {string[]} prompts 提示词数组
 * @returns {string[]} 替换后的提示词数组
 */
export function replaceVariablesBatch(prompts) {
    try {
        debugLog("变量替换器: 开始批量替换变量");

        if (!Array.isArray(prompts)) {
            debugLog("变量替换器: 输入不是数组，返回空数组");
            return [];
        }

        // 获取用户和角色名称（只获取一次，提高性能）
        const { userName, charName } = getUserAndCharNames();

        debugLog(`变量替换器: 批量替换 - 用户: ${userName}, 角色: ${charName}`);

        const replacedPrompts = prompts.map(prompt => {
            if (!prompt || typeof prompt !== 'string') {
                return prompt || "";
            }

            let replaced = prompt;

            // 替换所有变量格式
            replaced = replaced.replace(/\{\{user\}\}/gi, userName);
            replaced = replaced.replace(/\{\{char\}\}/gi, charName);
            replaced = replaced.replace(/\{\{USER\}\}/gi, userName);
            replaced = replaced.replace(/\{\{CHAR\}\}/gi, charName);

            return replaced;
        });

        debugLog("变量替换器: 批量替换完成");
        return replacedPrompts;

    } catch (error) {
        errorLog("变量替换器: 批量替换变量失败", error);
        return prompts; // 出错时返回原始数组
    }
}

/**
 * 检查提示词中是否包含需要替换的变量
 * @param {string} prompt 提示词
 * @returns {boolean} 是否包含变量
 */
export function hasVariables(prompt) {
    if (!prompt || typeof prompt !== 'string') {
        return false;
    }

    const variablePatterns = [
        /\{\{user\}\}/i,
        /\{\{char\}\}/i,
        /\{\{USER\}\}/i,
        /\{\{CHAR\}\}/i,
        /<user>/i,
        /<char>/i
    ];

    return variablePatterns.some(pattern => pattern.test(prompt));
}


