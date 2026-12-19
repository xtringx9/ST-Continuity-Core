// src/services/aiCaller.js
// 底层 AI 调用封装：支持 raw（自定义提示词）和 pipeline（走 ST 管线）两种模式
// 支持独立 API（通过 CHAT_COMPLETION_SETTINGS_READY 拦截）
// pipeline 模式：prepareOpenAIMessages 组装提示词 + sendOpenAIRequest 发送请求
// raw 模式：generateRaw 发送自定义提示词
// 每次调用触发 debug 事件，供 debug 面板展示

import {
    generateRaw,
    Generate,
    eventSource,
    event_types,
    chat,
    name1,
    saveSettings,
    saveSettingsDebounced,
    showSwipeButtons,
    substituteParams,
} from '../../../../../../script.js';
import { cancelDebounce } from '../../../../../utils.js';
import {
    sendOpenAIRequest,
    oai_settings,
    openai_settings,
    openai_setting_names,
    settingsToUpdate,
    promptManager,
} from '../../../../../openai.js';
import { MacrosParser } from '../../../../../macros.js';
import { getPromptBindings, WB_BIND_MODE } from '../features/prompt-binding/promptBindingState.js';
import configManager from '../singleton/configManager.js';
import { debugLog, infoLog, errorLog, warnLog } from '../utils/logger.js';
import { SECRET_KEYS, secret_state, readSecretState } from '../../../../../secrets.js';
import { rotateSecretQuiet } from './secretRotator.js';
import { computePipelineVisibleFloorWindow } from './image/imagePipelineWindowCore.js';

const LOG_TAG = 'AiCaller';

// ⚠️ 2026-08-27 单飞锁（方案 A）：临时预设应用/恢复是全局共享 oai_settings 上的操作，
//   多个 _callPipeline 并发/重叠时若用"跳过旧恢复"策略会导致 oai_settings 最终停在临时候选
//   预设而非原始值，被 ST saveSettings 落盘即"预设被覆盖保存"。
//   改用语义明确的互斥锁，保证「apply 预设 → Generate dryRun 组装 → restore」整段临界区串行，
//   任一时刻只有一个调用占用 oai_settings，restore 必然回到原始值。
//   锁只覆盖 apply→restore 窗口（含 await Generate），发送阶段（sendOpenAIRequest）在 restore
//   之后，不占锁，避免把网络等待也串行化。
// ⚠️ 2026-08-28 修复：旧实现用全局变量 presetLockRelease 记录「当前持有者的 release」，≥2 个并发
//   等锁时会互相覆盖——A 释放时解析的是 B 的 resolver，而 B 等的是 A 的 promise，B/C 永久挂起
//   （表现为异步生成偶发不返回）。改为「排队尾 + 每个等锁者各自持有自己的 release」。
let presetLockTail = Promise.resolve();

/**
 * 获取预设临界区锁：等待前一个持有者释放后再进入，保证串行。
 * @returns {Promise<function(): void>} 本次持有的释放函数（必须与 acquire 成对调用，异常路径亦然）
 */
async function acquirePresetLock() {
    let release;
    const myTurn = new Promise((resolve) => { release = resolve; });
    const prev = presetLockTail;
    // 队尾挂上「上一段结束后才轮到本次」，下一段等锁者会排在本次之后
    presetLockTail = prev.then(() => myTurn);
    await prev;
    return release;
}

// ⚠️ 2026-12-04 发送期串行锁（修复独立 API 串台）：
//   CHAT_COMPLETION_SETTINGS_READY 是全局事件，且 ST 不提供请求标识；多个生成同时存活时，
//   先发送的请求会触发所有监听器，后注册者会覆盖前者的 custom_url / source / key
//   → 请求被发到错误的端点，同时另一个请求退回主 API。
//   现在把「注册拦截器 → 等到本请求的发送事件」整段串行，并用 messages 数组引用精确匹配。
let sendInterceptLockTail = Promise.resolve();

/**
 * 获取发送拦截器锁：任一时刻只有一个扩展请求持有 SETTINGS_READY 拦截器。
 * @returns {Promise<function(): void>} 释放函数（必须与 acquire 成对调用）
 */
async function acquireSendInterceptLock() {
    let release;
    const myTurn = new Promise((resolve) => { release = resolve; });
    const prev = sendInterceptLockTail;
    sendInterceptLockTail = prev.then(() => myTurn);
    await prev;
    return release;
}

/**
 * 在串行锁内执行一次发送：注册 SETTINGS_READY 拦截器 → 触发 send() → 命中本请求后释放。
 * 拦截器只处理 messages 引用与本次发送数组一致的事件，避免改到并发的其他请求。
 *
 * @param {object} params
 * @param {object} [params.customApi] 独立 API 配置
 * @param {object} params.capture 调用捕获对象（写入 apiUsed）
 * @param {object} params.options 调用参数（用于 onApiUsed 回调）
 * @param {() => any} params.send 实际发送函数
 * @param {() => (Array|null)} [params.getExpectedMessages] 本请求将发送的 messages 数组
 */
async function sendWithSettingsInterceptor({ customApi, capture, options, send, getExpectedMessages }) {
    const release = await acquireSendInterceptLock();
    let released = false;
    const releaseOnce = () => { if (!released) { released = true; release(); } };

    const useSecretChannel = !!(customApi && customApi.secretId);
    let restoreSecretId = null;
    if (useSecretChannel) {
        restoreSecretId = await _transientlyActivateSecret(customApi.secretId);
    }

    const handler = (data) => {
        // 只处理本请求自己的发送事件：ST 的 sendOpenAIRequest 会对 messages 做一次 filter（新数组、
        // 元素引用不变），故按「长度 + 逐项引用」匹配，避免并发的其他请求被本拦截器改写。
        const expected = typeof getExpectedMessages === 'function' ? getExpectedMessages() : null;
        if (Array.isArray(expected)) {
            const actual = data?.messages;
            let matched = Array.isArray(actual) && actual.length === expected.length;
            if (matched) {
                for (let i = 0; i < expected.length; i++) {
                    if (actual[i] !== expected[i]) { matched = false; break; }
                }
            }
            if (!matched) return;
        }

        const isCustom = !!(customApi && customApi.apiurl);
        if (isCustom) {
            if (useSecretChannel) {
                // secretId 通道：source=custom + custom_url，服务端用临时激活的 CUSTOM 密钥
                delete data.reverse_proxy;
                delete data.proxy_password;
                data.chat_completion_source = 'custom';
                data.custom_url = customApi.apiurl;
            } else {
                // 明文 key 通道：保持原语义（openai/claude + reverse_proxy + proxy_password）
                data.reverse_proxy = customApi.apiurl;
                data.chat_completion_source = customApi.source || 'openai';
                data.proxy_password = customApi.key || '';
            }
            if (customApi.model) data.model = customApi.model;
            if (customApi.temperature !== undefined) data.temperature = customApi.temperature;
            if (customApi.max_tokens > 0) data.max_tokens = customApi.max_tokens;
        }
        capture.apiUsed = {
            apiurl: isCustom ? customApi.apiurl : (data.reverse_proxy || ''),
            model: isCustom ? (customApi.model || data.model) : (data.model || ''),
            source: isCustom ? (useSecretChannel ? 'custom' : (customApi.source || 'openai')) : (data.chat_completion_source || ''),
            temperature: isCustom ? (customApi.temperature ?? data.temperature) : (data.temperature),
            max_tokens: isCustom ? (customApi.max_tokens ?? data.max_tokens) : (data.max_tokens),
            custom: isCustom, // 标记是否为独立 API
            viaSecret: useSecretChannel, // 是否经服务端 secretId 通道
        };
        // 实时推送 API 信息（阶段 2：生成中面板显示「API 信息」）
        options.onApiUsed?.(capture.apiUsed);
        debugLog(LOG_TAG, isCustom ? '独立 API 拦截已生效' : '主 API 信息已捕获', capture.apiUsed);
        releaseOnce();
    };

    eventSource.on(event_types.CHAT_COMPLETION_SETTINGS_READY, handler);
    try {
        return await send();
    } finally {
        eventSource.removeListener(event_types.CHAT_COMPLETION_SETTINGS_READY, handler);
        // 还原临时激活的密钥。⚠️ 仅当全局激活的仍是本次用的密钥时才还原，
        // 避免并发的下一个任务刚激活了自己的密钥又被本任务的收尾覆盖。
        if (restoreSecretId && customApi?.secretId) {
            try {
                const active = (secret_state[SECRET_KEYS.CUSTOM] || []).find(s => s && s.active);
                if (active && String(active.id) === String(customApi.secretId)) {
                    rotateSecretQuiet(SECRET_KEYS.CUSTOM, restoreSecretId);
                }
            } catch (e) { /* 忽略还原失败 */ }
        }
        releaseOnce();
    }
}

// ===== 临时预设应用方式（2026-08-28，A/B 对比用，改这一行即可切换）=====
// ST 的 dryRun 组装只认「活动的设置对象」，要让它读非当前预设只有两条路：
//   'serviceSettings'（路 b）：只临时替换 promptManager.serviceSettings 的引用 → oai_settings
//       一个字节都不改，settings.json 不可能被写脏（saveSettings 只序列化 oai_settings）。
//       条目 / 顺序 / 上下文预算照样生效；代价是「组装代码里直接读 oai_settings」的格式类字段
//       （names_behavior / wi_format / wrap_in_quotes / scenario_format / personality_format /
//       new_chat_prompt 等）仍用当前预设。
//   'oaiSettings'（路 a，旧行为）：临时写 oai_settings 字段（温度等请求参数也会被写），
//       需要配合防落盘（cancelDebounce + restore 后重存）；出问题时切回这里即可。
const PRESET_APPLY_MODE = 'serviceSettings';

/** 深拷贝应用值：对象/数组字段绝不按引用赋给 oai_settings，避免污染已保存的预设本体。 */
function _clonePresetValue(value) {
    if (typeof structuredClone === 'function') {
        try { return structuredClone(value); } catch (e) { /* 回退 JSON */ }
    }
    return JSON.parse(JSON.stringify(value));
}

/**
 * 临时把指定 secretId 设为 api_key_custom 的激活密钥（走 ST 服务端 CUSTOM 通道时用）。
 * ⚠️ 方案 B（2026-08-26）：浏览器拿不到 api_key_custom 原文（ST 默认不暴露），只能让服务端
 *    readSecret(CUSTOM) 读「激活」密钥。这里临时切到目标密钥，生成完由调用方 finally 还原，
 *    避免长期改变 ST 全局激活密钥。
 * @param {string} [secretId] 要临时激活的 secretId；缺省则不做任何事
 * @returns {Promise<string|null>} 切换前原本激活的 secretId（供还原），无切换时返回 null
 */
async function _transientlyActivateSecret(secretId) {
    if (!secretId) return null;
    try {
        if (!secret_state[SECRET_KEYS.CUSTOM]) {
            await readSecretState();
        }
        const prior = (secret_state[SECRET_KEYS.CUSTOM] || []).find(s => s && s.active);
        const priorId = prior?.id || null;
        // 静默旋转：不走 ST rotateSecret（会触发 #main_api change → 自动重连 → 切预设/拉模型，卡顿且干扰并发预设保护）
        await rotateSecretQuiet(SECRET_KEYS.CUSTOM, secretId);
        debugLog(LOG_TAG, `已临时激活 secretId=${secretId}（前激活=${priorId || '无'}）`);
        return priorId;
    } catch (e) {
        errorLog(LOG_TAG, '临时激活 secretId 失败:', e);
        return null;
    }
}

/** 调试拦截发送时返回的占位响应（configManager.debug.interceptSend 开启时使用） */
const INTERCEPT_MOCK_RESPONSE = '[拦截测试] aiCaller 发送已被调试开关拦截，未实际调用 API。';

/**
 * 组装失败时的兜底数组构造（2026-08-18 简化，用户拍板）：
 * 不塞历史楼层，仅一条「提示词 + 角色」。
 * @param {number} truncateToMesId 目标楼层（保留签名兼容调用方，不再用于遍历）
 * @param {string} quietPrompt 生成指令
 * @param {string} fallbackPromptRole 补末尾消息角色
 * @param {boolean} alreadyPushed 是否已走 pushpop（保留签名兼容；兜底数组与 pushpop 无关）
 * @returns {Array<{role:string, content:string}>}
 */
function _buildFallbackChat(truncateToMesId, quietPrompt, fallbackPromptRole, alreadyPushed, replaceChatWithText = '') {
    const out = [];
    if (replaceChatWithText) {
        out.push({ role: 'assistant', content: replaceChatWithText });
    }
    if (quietPrompt) {
        out.push({ role: fallbackPromptRole, content: quietPrompt });
    }
    debugLog(LOG_TAG, `兜底数组构造完成：${out.length} 条（${replaceChatWithText ? '番外正文+' : ''}提示词+角色）`);
    return out;
}

/**
 * 构造 pushpop 的临时消息（生成指令）。
 * ⚠️ 2026-08-18 简化：pushpop 是「生成指令作为最后 user 消息」语义，恒为 user 消息；
 *   提示词组角色（fallbackPromptRole）仅用于组装后兜底 push（_callPipeline 391 行），与 pushpop 无关。
 * @param {string} quietPrompt 生成指令
 * @param {string} name 用户名
 * @returns {{is_user:true, mes:string, name:string}}
 */
function _buildPushedMessage(quietPrompt, name) {
    return { is_user: true, mes: quietPrompt, name };
}

/**
 * 弹出临时 push 的生成指令 user 消息。只在临时消息仍存在时移除，绝不误删其他消息。
 * ⚠️ 2026-08-23：正常路径临时消息必在 chat[last]，用「位置+引用」判断最安全（主路径）。
 *   但异常/中断时 await Generate 等异步窗口可能被 ST 追加/重排 chat，导致临时消息不再位于
 *   chat[last] → 仅位置判断会漏 pop、残留 is_user 脏楼层（用户复现：api 未连接时 push 没 pop）。
 *   故加引用兜底：chat.indexOf 用 === 按对象身份匹配，只能命中本次创建的 pushedUserMessage，
 *   命中即 splice 移除，杜绝误删其他消息。
 * @param {object} pushedUserMessage 本次创建的临时消息对象（不存在则返回 false）
 * @returns {boolean} 是否实际移除
 */
function _popPushedMessage(pushedUserMessage) {
    if (!pushedUserMessage || !Array.isArray(chat)) return false;
    // 1) 主路径：临时消息仍在末尾 → pop 最安全
    if (chat[chat.length - 1] === pushedUserMessage) {
        chat.pop();
        return true;
    }
    // 2) 引用兜底：chat 元素被重排但对象未变 → 按引用定位移除（只匹配本对象）
    const refIdx = chat.indexOf(pushedUserMessage);
    if (refIdx !== -1) {
        chat.splice(refIdx, 1);
        return true;
    }
    // 3) 内容兜底（2026-08-23）：ST 生成期间可能对 chat 重建/深拷（swipe 机制），临时消息以
    //    新对象复制进新数组 → 上面引用判断全失效 → 残留。末尾往前找「is_user + name===name1 +
    //    mes 与本条指令完全一致」的消息移除；命中条件苛刻，误删他消息概率极低。
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && m.is_user && m.mes === pushedUserMessage.mes && m.name === pushedUserMessage.name) {
            chat.splice(i, 1);
            return true;
        }
    }
    return false;
}

/**
 * 临时应用过预设后，强制 PromptManager 用已恢复的原数据重绘一次，
 * 以覆盖 dryRun 组装期间延迟异步渲染可能残留的“临时预设条目”帧。
 * ⚠️ 2026-08-29：只要本次临时应用过任意预设字段（有备份）就重绘。
 *   旧判定「仅覆盖 prompt_order/prompts 才重绘」会漏掉两类情况，导致 UI 列表残留临时预设条目：
 *   ① 异步预设只改了 openai_stream/temperature 等字段，压根没动 prompts/prompt_order；
 *   ② promptBinding 动过 prompt_order，但无条目命中后备份被撤销（_applyPromptBindingsToPresetOrder 内 splice）。
 *   而 dryRun 期间 ST 的延迟重绘抓到中间态，仍会把临时条目画到 UI；此时若不重绘回去 → 列表停在临时预设。
 *   多触发一次 render(false) 仅重绘列表、不触发 tryGenerate/二次组装，开销可忽略。
 * ⚠️ 2026-08-28：入参改为布尔（本次是否真的临时应用过预设）。
 * ⚠️ 2026-08-28（性能）：**仅路 a 调用**。路 b 不写 oai_settings，ST 的 dryRun 路径也不会重绘
 *   （openai.js:1527 只在 dryRun === false 时 render），因此不存在“临时条目残留”，
 *   而 render(false) 会把整个提示词列表 innerHTML 清空重建 → 每次生成都闪一下且明显耗性能，故跳过。
 * @param {boolean} applied 本次是否临时应用过预设（路 a：备份数组非空）
 */
function _refreshPromptManagerAfterPresetRestore(applied) {
    if (!applied) return;
    if (!promptManager || typeof promptManager.render !== 'function') return;
    try {
        // afterTryGenerate=false：只重绘列表，不触发 tryGenerate/二次组装
        promptManager.render(false);
        debugLog(LOG_TAG, '临时预设已还原，强制 PromptManager 用原数据重绘（清除临时预设条目残留）');
    } catch (e) {
        debugLog(LOG_TAG, `恢复预设后刷新 PromptManager UI 失败（忽略）:`, e);
    }
}

/**
 * ⚠️ 2026-08-29 防误保存：临时应用预设期间屏蔽所有「更新/保存预设」入口。
 * 背景：#update_oai_preset（index.html:202，是 div.menu_button 而非 <button>，故 disabled 属性无效）
 *   点击时以 oai_settings.preset_settings_openai 为文件名、以内存 oai_settings 为内容写盘
 *   （openai.js:6276-6278）。而 dryRun 组装期间 ST 会延迟重绘 PromptManager，把 UI 条目列表画成
 *   临时预设的条目；此时 preset_settings_openai 仍是原预设名（本模块不覆盖该键），
 *   于是呈现「列表变了、预设名没变」→ 用户极易误点保存，把临时预设条目写进自己的真实预设文件。
 * 需屏蔽的入口（两个）：
 *   ① ST 原生「更新预设」：#update_oai_preset，div.menu_button → 用 pointer-events:none 挡真实鼠标 + 变暗。
 *   ② CC「搜索定位」面板自带保存按钮：.cc-pm-search-save（promptEntrySearch.js:414，<button>，
 *      内部转发 nativeBtn.click() 即 ①）。它是真 <button>，disabled 可同时挡真实点击与程序化 .click()，
 *      故用 disabled 直接断掉「用户点它 → nativeBtn.click() → 保存」的整条链路（纯 pointer-events 挡不住转发）。
 *   功能关闭时（configManager.getStFeatureEnhanceConfig().promptEntrySearch.enabled !== true）跳过 ②，不查 DOM。
 * 做法：apply 期间屏蔽、restore 后还原；不改动 oai_settings 任何数据，纯交互层拦截，无污染风险。
 * @param {boolean} blocked true=屏蔽点击，false=解除屏蔽
 */
function _blockPresetSaveButton(blocked) {
    try {
        // ① ST 原生「更新预设」按钮（div.menu_button，disabled 无效 → 用 pointer-events）
        const nativeBtn = document.getElementById('update_oai_preset');
        if (nativeBtn) {
            nativeBtn.style.pointerEvents = blocked ? 'none' : '';
            nativeBtn.style.opacity = blocked ? '0.4' : '';
        }
        // ② CC 搜索定位面板保存按钮（<button>，disabled 可挡住其转发 nativeBtn.click() 的链路）
        //   先经 configManager 判断功能是否开启：关闭时该按钮本就不存在，不必查 DOM。
        if (configManager.getStFeatureEnhanceConfig()?.promptEntrySearch?.enabled === true) {
            const ccSearchSave = document.querySelector('.cc-pm-search-save');
            if (ccSearchSave) {
                ccSearchSave.disabled = blocked;
                ccSearchSave.style.opacity = blocked ? '0.4' : '';
            }
        }
    } catch (e) {
        debugLog(LOG_TAG, `${blocked ? '屏蔽' : '解除屏蔽'}「更新预设」按钮失败（忽略）:`, e);
    }
}

/**
 * 临时应用 ST OpenAI 预设到 oai_settings（dryRun 组装期间用，2026-08-18）。
 * ⚠️ 只覆盖「组装内容相关」字段：按 settingsToUpdate 映射遍历，跳过 isConnection（模型/URL/source 等
 *   连接绑定字段——组装内容无关，且发送阶段反正被 customApi 拦截覆盖）。
 * ⚠️ 不触发 OAI_PRESET_CHANGED 事件/UI 刷新（纯内存覆盖，无副作用）。
 * ⚠️ 2026-08-18 增强：若「提示词条目·聊天绑定」（promptBinding）功能开启，把当前聊天的条目绑定
 *   （on/off）应用到目标预设的 prompt_order 条目 enabled 上，实现对拿来 dryRun 组装的那个预设的条目开关。
 * @param {string} presetName ST OpenAI 预设名（openai_setting_names 的 key，空=用当前预设不覆盖）
 * @returns {Array<{setting:string, oldValue:*}>|null} 备份数组（供 _restorePresetForAssembly 恢复）
 */
function _applyPresetForAssembly(presetName) {
    if (!presetName || typeof presetName !== 'string') return null;
    const idx = openai_setting_names?.[presetName];
    const preset = idx !== undefined ? openai_settings?.[idx] : null;
    if (!preset || typeof preset !== 'object') {
        warnLog(LOG_TAG, `找不到 ST OpenAI 预设: ${presetName}，本次生成使用当前预设`);
        return null;
    }
    // ⚠️ 2026-08-27：单飞锁（方案 A）已保证本临界区串行，无需 opId 并发校验。
    const fields = [];
    try {
        for (const [presetKey, [, setting, , isConnection]] of Object.entries(settingsToUpdate)) {
            if (isConnection) continue; // 连接绑定字段（模型/URL/source 等）不覆盖
            if (preset[presetKey] === undefined) continue; // 预设没有该字段 → 不动
            // ✅ Hole2：对象/数组字段（prompt_order/prompts/extensions）深拷贝后再赋，
            //   绝不引用预设本体，避免组装期间被就地修改而污染用户已保存的预设。
            const value = typeof preset[presetKey] === 'object' && preset[presetKey] !== null
                ? _clonePresetValue(preset[presetKey])
                : preset[presetKey];
            fields.push({ setting, oldValue: oai_settings[setting] });
            oai_settings[setting] = value;
        }
    } catch (e) {
        // ✅ Hole1：中途抛错时把已记录的备份就地还原，保证 oai_settings 不残留临时预设值，
        //   避免「备份丢失 → finally 空恢复 → 切不回去」。
        for (const { setting, oldValue } of fields) oai_settings[setting] = oldValue;
        errorLog(LOG_TAG, `临时应用 ST OpenAI 预设失败，已还原已改字段:`, e);
        throw e;
    }
    // promptBinding 增强：功能开启才处理，否则保持现有逻辑（用户拍板，2026-08-18）
    // ✅ Hole1 兜底：此附加逻辑单独 try/catch，抛错也不丢弃已收集的备份（fields 一定随返回值返回）。
    if (configManager.getStFeatureEnhanceConfig()?.promptBinding?.enabled === true) {
        try {
            _applyPromptBindingsToPresetOrder(fields);
        } catch (e) {
            errorLog(LOG_TAG, `应用 promptBinding 到目标预设失败，已忽略（预设备份仍保留）:`, e);
        }
    }
    if (fields.length === 0) return null;
    // ⚠️ 仅在此处（已确认 fields 非空、后续 restore 必然执行）才屏蔽保存按钮，
    //   保证 _blockPresetSaveButton(true/false) 严格配对，绝不残留屏蔽态。
    _blockPresetSaveButton(true);
    debugLog(LOG_TAG, `已临时应用 ST OpenAI 预设「${presetName}」，覆盖 ${fields.length} 个组装相关字段`);
    return fields;
}

/**
 * 计算「应用当前聊天条目绑定后」的 prompt_order 深拷贝（不改入参、不碰 oai_settings）。
 * 生效原理：组装时 getPromptCollection 用 `entry.enabled` 决定是否纳入（PromptManager.js:1533）。
 * @param {Array} order 源 prompt_order（预设本体 / 组装视图的克隆体均可）
 * @returns {{ order: Array, appliedCount: number }|null} 无绑定或无命中条目 → null
 */
function _buildPromptOrderWithBindings(order) {
    const bindings = getPromptBindings();
    if (!bindings || typeof bindings !== 'object') return null;
    const entries = Object.entries(bindings).filter(([, mode]) => mode === WB_BIND_MODE.ON || mode === WB_BIND_MODE.OFF);
    if (entries.length === 0) return null;
    if (!Array.isArray(order)) return null;

    // 定位 activeCharacter 对应的 order 列表（global strategy 下 activeCharacter.id=dummyId）
    const activeId = promptManager?.activeCharacter ? String(promptManager.activeCharacter.id) : null;
    const charOrder = activeId !== null ? order.find(l => String(l.character_id) === activeId) : null;
    if (!charOrder || !Array.isArray(charOrder.order)) return null;

    // 深拷贝后修改（避免污染预设本体 / 组装视图）
    const clonedOrder = structuredClone(order);
    const clonedCharOrder = clonedOrder.find(l => String(l.character_id) === activeId);
    let appliedCount = 0;
    for (const [identifier, mode] of entries) {
        const entry = (clonedCharOrder?.order || []).find(e => e.identifier === identifier);
        if (!entry) continue; // 目标预设没有该条目 → 跳过
        entry.enabled = (mode === WB_BIND_MODE.ON);
        appliedCount++;
    }
    return { order: clonedOrder, appliedCount };
}

/**
 * 路 a 用：把当前聊天的提示词条目绑定应用到 oai_settings.prompt_order（临时覆盖视图）。
 * ⚠️ 备份保护：只要改了 prompt_order 条目就必须把 prompt_order 加入备份（无论是否被预设覆盖），
 *   否则恢复时 finally 不还原 → 残留污染。若无条目命中则撤销该备份。
 * @param {Array<{setting:string, oldValue:*}>} fields 备份数组（_applyPresetForAssembly 传入，可能已含 prompt_order）
 */
function _applyPromptBindingsToPresetOrder(fields) {
    const result = _buildPromptOrderWithBindings(oai_settings.prompt_order);
    if (!result) return;

    // ⚠️ 备份 prompt_order 原值（引用）；若已被预设覆盖则 fields 已含，勿重复
    if (!fields.some(f => f.setting === 'prompt_order')) {
        fields.push({ setting: 'prompt_order', oldValue: oai_settings.prompt_order });
    }
    oai_settings.prompt_order = result.order;
    if (result.appliedCount > 0) {
        debugLog(LOG_TAG, `promptBinding 已应用：${result.appliedCount} 个条目按聊天绑定开关（目标预设 prompt_order）`);
    } else {
        // 无条目命中：撤销刚加的 prompt_order 备份（引用已换为等价深拷贝，无害）
        const idx = fields.findIndex(f => f.setting === 'prompt_order');
        if (idx >= 0) fields.splice(idx, 1);
    }
}

/**
 * 恢复临时应用的 ST OpenAI 预设（组装完成后立即调用；异常/中止由 finally 兜底）。
 * @param {Array<{setting:string, oldValue:*}>|null} fields _applyPresetForAssembly 返回的备份
 */
function _restorePresetForAssembly(fields) {
    if (!Array.isArray(fields) || fields.length === 0) return;
    // ⚠️ 2026-08-27：单飞锁（方案 A）已保证临界区串行，本函数必然对应唯一活跃应用，
    //   无需再校验 opId 跳过——直接恢复全部备份字段，oai_settings 必然回到原始值。
    for (const { setting, oldValue } of fields) {
        oai_settings[setting] = oldValue;
    }
    // 解除「更新预设」按钮屏蔽（与 _applyPresetForAssembly 内的屏蔽严格配对）
    _blockPresetSaveButton(false);
    debugLog(LOG_TAG, `已恢复 oai_settings（${fields.length} 个字段回到原值）`);
}

/**
 * 路 b（2026-08-28）：临时替换 promptManager.serviceSettings 的**引用**，让 ST 的 dryRun 组装读到
 * 目标预设，而 oai_settings 一个字节都不改（→ settings.json 不可能被写脏）。
 * 只覆盖「组装唯一经该对象读取」的字段（openai.js:1480-1481 取上下文预算，
 *   PromptManager.js:1213/1263/1526 取顺序与条目）：prompts / prompt_order /
 *   openai_max_context / openai_max_tokens。
 * 其余组装字段是组装代码直接读 oai_settings 的（names_behavior / wi_format / wrap_in_quotes /
 *   scenario_format / personality_format / new_chat_prompt 等），本路线不跟随目标预设。
 * @param {string} presetName 目标预设名（openai_setting_names 的 key）
 * @returns {{ settings: object, changed: number }|null} 备份（供 _restorePresetFromPromptManager）
 */
function _applyPresetForAssemblyViaPromptManager(presetName) {
    if (!presetName || typeof presetName !== 'string') return null;
    const pm = promptManager;
    if (!pm || typeof pm !== 'object' || !pm.serviceSettings) {
        warnLog(LOG_TAG, 'promptManager 未初始化，本次生成使用当前预设');
        return null;
    }
    const idx = openai_setting_names?.[presetName];
    const preset = idx !== undefined ? openai_settings?.[idx] : null;
    if (!preset || typeof preset !== 'object') {
        warnLog(LOG_TAG, `找不到 ST OpenAI 预设: ${presetName}，本次生成使用当前预设`);
        return null;
    }

    // ⚠️ 浅拷贝出一份「组装视图」：未列出的字段仍指向当前设置的值，只替换下面这 4 项。
    const view = { ...pm.serviceSettings };
    let changed = 0;
    if (preset.prompts !== undefined) { view.prompts = _clonePresetValue(preset.prompts); changed++; }
    if (preset.prompt_order !== undefined) { view.prompt_order = _clonePresetValue(preset.prompt_order); changed++; }
    if (preset.openai_max_context !== undefined) { view.openai_max_context = preset.openai_max_context; changed++; }
    if (preset.openai_max_tokens !== undefined) { view.openai_max_tokens = preset.openai_max_tokens; changed++; }
    if (changed === 0) return null;

    // 提示词条目·聊天绑定：改在克隆体的 prompt_order 上（不碰预设本体、不碰 oai_settings）
    if (configManager.getStFeatureEnhanceConfig()?.promptBinding?.enabled === true) {
        try {
            const bound = _buildPromptOrderWithBindings(view.prompt_order);
            if (bound) {
                view.prompt_order = bound.order;
                if (bound.appliedCount > 0) {
                    debugLog(LOG_TAG, `promptBinding 已应用到路 b 组装视图：${bound.appliedCount} 个条目按聊天绑定开关`);
                }
            }
        } catch (e) {
            errorLog(LOG_TAG, '应用 promptBinding 到路 b 组装视图失败，已忽略:', e);
        }
    }

    const backup = { settings: pm.serviceSettings, changed };
    pm.serviceSettings = view;
    debugLog(LOG_TAG, `[路 b] 已临时替换 promptManager.serviceSettings → 预设「${presetName}」（覆盖 ${changed} 个组装字段，oai_settings 未改动）`);
    return backup;
}

/**
 * 路 b 的恢复：把 promptManager.serviceSettings 换回原引用（oai_settings 自始至终未被写过）。
 * @param {{settings:object}|null} backup _applyPresetForAssemblyViaPromptManager 的返回值
 */
function _restorePresetFromPromptManager(backup) {
    if (!backup || !backup.settings) return;
    if (!promptManager) return;
    promptManager.serviceSettings = backup.settings;
    debugLog(LOG_TAG, '[路 b] 已恢复 promptManager.serviceSettings（oai_settings 全程未被写入）');
}

/**
 * 防落盘自愈（2026-08-28）：临时预设窗口内若有 settings 保存被 flush，settings.json 里已是
 * 临时预设的脏值（ST 的 saveSettings 直接序列化实时 oai_settings，见 script.js:7047-7072）。
 * 用还原后的 oai_settings 立即重存一次覆盖脏值；同时把「窗口前被 cancelDebounce 取消掉的
 * 待落盘改动」一并补存，避免丢失。
 * ⚠️ 调用方必须在 restore 之后、**释放预设锁之前**调用：saveSettings 的函数体在首个 await 前
 *   就同步完成 JSON 序列化（fetch 的 body 参数），此刻 oai_settings 已还原且下一段等锁者尚未进入
 *   → 序列化瞬间绝不落在别人的临时预设窗口里。
 * ⚠️ 不 await：网络落地不是关键，关键是序列化已经用还原值完成，避免把网络等待塞进临界区。
 * @param {boolean} shouldHeal 本流程是否走过「取消待保存 + 临时写 oai_settings」这套动作
 *   （= presetName 非空；为空时既没取消保存也没改 oai_settings，无需自愈）
 */
function _healSettingsAfterPresetWindow(shouldHeal) {
    if (!shouldHeal) return;
    try {
        saveSettings();
        debugLog(LOG_TAG, '已在预设还原后重存 settings（覆盖窗口期可能被写脏的值）');
    } catch (e) {
        errorLog(LOG_TAG, '预设还原后重存 settings 失败（忽略）:', e);
    }
}

/**
 * AI 调用器
 *
 * 用法：
 *   const result = await aiCaller.call({ mode: 'raw', prompt: [...], customApi: {...} });
 *   const result = await aiCaller.call({ mode: 'pipeline', quietPrompt: '...', injectPrompt: '...', customApi: {...} });
 */
export const aiCaller = {
    /**
     * 调用 AI 生成
     * @param {object} options
     * @param {'raw'|'pipeline'} options.mode - 调用模式
     * @param {Array<{role:string,content:string}>} [options.prompt] - raw 模式的消息数组
     * @param {string} [options.quietPrompt] - pipeline 模式的 quietPrompt（用户输入内容）
     * @param {string} [options.injectPrompt] - pipeline 模式注入到 extension_prompts 的指令文本
     * @param {object} [options.customApi] - 独立 API 配置
     * @param {string} [options.customApi.apiurl] - API URL
     * @param {string} [options.customApi.key] - API Key
     * @param {string} [options.customApi.model] - 模型名
     * @param {string} [options.customApi.source] - API 类型 (openai/etc)
     * @param {number} [options.customApi.temperature] - 温度
     * @param {number} [options.customApi.max_tokens] - 最大 token
     * @param {number} [options.responseLength] - 响应长度限制
     * @param {string} [options.presetName] - pipeline 模式：dryRun 组装时临时使用的 ST OpenAI 预设名（空=用当前预设）
     * @returns {Promise<{text: string, debug: {prompt: string|Array, response: string, apiUsed: object}}>}
     */
    async call(options = {}) {
        const { mode } = options;
        const callStartedAt = Date.now();
        // 包装 onStream：统计本次是否收到过流式数据（供“结束情况”诊断）。纯扩展，不改变现有回调语义。
        const userOnStream = options.onStream;
        let streamed = false;
        // 最近一次流式累计文本：调用抛错（中止/断流）时 result 仍为空字符串，
        // 用它在 debugInfo.response 兜底，避免「已收到的几个字」在失败记录里被清空。
        let lastStreamText = '';
        options.onStream = (t) => {
            streamed = true;
            if (typeof t === 'string') lastStreamText = t;
            userOnStream?.(t);
        };
        let result = '';
        // apiUsed 由发送期的拦截器写入（见 sendWithSettingsInterceptor）
        const capture = { prompt: '', apiUsed: {} };

        let callError = null;
        try {
            if (mode === 'raw') {
                result = await this._callRaw(options, capture);
            } else if (mode === 'pipeline') {
                result = await this._callPipeline(options, capture);
            } else {
                throw new Error(`未知的调用模式: ${mode}`);
            }
            infoLog(LOG_TAG, `AI 调用完成，响应类型: ${typeof result}，长度: ${result?.length ?? 'null'}`);
            debugLog(LOG_TAG, `AI 原始响应内容（前500字）: ${String(result).substring(0, 500)}`);
        } catch (e) {
            callError = e;
            errorLog(LOG_TAG, `AI 调用失败(仍会触发 debug): ${e?.message || e}`);
        }

        const debugInfo = {
            prompt: capture.prompt,
            // 失败/中止时用已收到的流式文本兜底（result 为空），否则失败记录会丢掉半成品内容
            response: result || lastStreamText,
            apiUsed: capture.apiUsed || {},
            error: callError?.message || null,
            // 结束外围信息（方案A：纯扩展，不依赖 ST 透传）。status: 'success'|'error'；
            // streamed 表示本次是否收到过流式 chunk；textLength/durationMs 便于排查“半成品当成功”。
            endInfo: {
                status: callError ? 'error' : 'success',
                durationMs: Date.now() - callStartedAt,
                textLength: String(result ?? '').length,
                streamed,
            },
        };

        this._emitDebug(debugInfo);

        if (callError) {
            // 把 debugInfo 挂到 error 上,让上层 catch 能读取已捕获的提示词
            callError.debugInfo = debugInfo;
            throw callError;
        }

        return { text: result, debug: debugInfo };
    },

    /**
     * Raw 模式：自定义提示词
     * 使用 generateRaw，触发 CHAT_COMPLETION_PROMPT_READY 事件
     */
    async _callRaw(options, capture) {
        const { prompt, responseLength } = options;

        if (!prompt || !Array.isArray(prompt)) {
            throw new Error('raw 模式需要提供 prompt 消息数组');
        }

        /** @type {Array|null} raw 模式实际发送的 messages（用于拦截器匹配） */
        let sentMessages = null;
        const promptHandler = (eventData) => {
            if (Array.isArray(eventData.chat)) {
                // raw 发送时 generateRaw 会把该数组原样交给 sendOpenAIRequest，
                // 保存引用供发送期拦截器精确匹配本请求的 SETTINGS_READY。
                sentMessages = eventData.chat;
                capture.prompt = eventData.chat.map(m => ({ ...m }));
            }
        };
        eventSource.once(event_types.CHAT_COMPLETION_PROMPT_READY, promptHandler);

        const textPromptHandler = (eventData) => {
            if (typeof eventData.prompt === 'string') {
                capture.prompt = eventData.prompt;
            }
        };
        eventSource.once(event_types.GENERATE_AFTER_COMBINE_PROMPTS, textPromptHandler);

        try {
            // 调试拦截：不真正发送（raw 模式 prompt 即最终提示词，直接喂给 capture 供面板显示）
            if (configManager.isAiSendIntercepted()) {
                debugLog(LOG_TAG, '调试拦截：raw 模式不发送，返回占位响应');
                capture.prompt = prompt;
                return INTERCEPT_MOCK_RESPONSE;
            }
            const result = await sendWithSettingsInterceptor({
                customApi: options.customApi,
                capture,
                options,
                send: () => generateRaw({
                    prompt: prompt,
                    responseLength: responseLength || 500,
                }),
                getExpectedMessages: () => sentMessages,
            });
            return result || '';
        } finally {
            eventSource.removeListener(event_types.CHAT_COMPLETION_PROMPT_READY, promptHandler);
            eventSource.removeListener(event_types.GENERATE_AFTER_COMBINE_PROMPTS, textPromptHandler);
        }
    },

    /**
     * Pipeline 模式：dryRun 组装 ST 完整提示词 + 自行发送
     * 1. 临时隐藏 truncateToMesId 之后的楼层（is_system 标记，不保存，生成完还原）
     *    → 让 AI 只看到 0..truncateToMesId 的正文上下文
     * 2. 生成指令两种模式（开关 pushAsLastUser 控制）：
     *    - true：push 进 chat 作为「第 X+1 层 user 消息」（临时，生成完 pop）
     *      → chatHistory 最后一条是 user 生成指令，{{lastUserMessage}} 可取到它；quiet_prompt 传空
     *    - false：经 quiet_prompt 传入（system 角色，控制提示词末尾），不碰 chat
     * 3. Generate('quiet', opts, true) dryRun 组装完整提示词（ST 原生 coreChat：正则/文件/宏/世界书/预设全保留），
     *    捕获 CHAT_COMPLETION_PROMPT_READY 的 eventData.chat
     *    → dryRun 不锁发送按钮（可边聊边生成），不发请求
     * 4. 自行 sendOpenAIRequest 发送（customApi 拦截在内部生效 → 独立 API 可用）
     */
    async _callPipeline(options, capture) {
        const { quietPrompt, responseLength, truncateToMesId, pushAsLastUser, presetName, continuePrefix } = options;
        options.onAbort ||= null;

        // 补末尾生成指令消息的角色（默认 user；弹窗提示词组可传 role 覆盖本次生成）
        const fallbackPromptRole = options.fallbackPromptRole || 'user';

        // ⚠️ 2026-08-18 修复：try/finally 范围扩大到「隐藏楼层 + push + 宏注册」之前——
        //   此前这些修改 chat/宏的操作在 try 外，若其间抛错则 finally 的 pop/还原不执行，
        //   导致 chat 数组残留临时消息/楼层 is_system 污染（「中止/异常走不到收尾」）。
        // ⚠️ finally 引用的变量（hiddenBackup/pushedUserMessage/overrideLastUser）必须在 try 外声明
        //   （const 是块级作用域，try 内声明 finally 不可见 → ReferenceError）。
        /** @type {Array<{index:number, wasSystem:boolean}>} */
        const hiddenBackup = [];
        let pushedUserMessage = null;
        let pushedSyntheticStory = null;
        let overrideLastUser = false;
        let hiddenRestored = false;
        let pushedPopped = false;
        let syntheticPopped = false;
        let macroRestored = false;
        let presetRestored = false;
        // ⚠️ 2026-08-23 swipe 箭头补刷状态：组装完成 pop 后已补刷则置 true，
        //   finally 据此跳过重复补刷（避免正常路径刷两次；异常早退路径仍由 finally 兜底补刷）。
        let swipeRefreshed = false;
        /** @type {Array<{setting:string, oldValue:*}>|null} */
        let presetBackup = null;
        // ⚠️ 2026-08-28 路 b：本次替换 promptManager.serviceSettings 的备份（路 a 时恒为 null）
        /** @type {{settings:object, changed:number}|null} */
        let presetPmBackup = null;
        // ⚠️ 2026-08-27 单飞锁（方案 A）：预设临界区锁释放标志，与 presetRestored 对齐，确保每 acquire 必 release。
        let presetLockReleased = false;
        // ⚠️ 2026-08-28：本次 acquire 拿到的 release 函数（每个等锁者各自持有，不再用全局变量）
        /** @type {function(): void|null} */
        let presetLockReleaseFn = null;
        // ⚠️ 2026-08-23 PromptManager UI 残留修复：临时预设覆盖了 prompt_order/prompts 时，
        //   dryRun 组装会触发 renderPromptManager 的延迟异步重绘，可能抓到“已覆盖、未恢复”的中间态，
        //   把临时预设的条目画出来（数据已还原、UI 残留到下一次 renderDebounced）。故在恢复预设后强制用
        //   原数据重绘一次；此标志避免正常/异常路径重复触发。
        let presetUiRefreshed = false;

        try {
        // ⚠️ 单飞锁必须在改动 chat 之前获取：并发生成若先隐藏楼层/临时 push 生成指令再排队，
        //   持锁者组装时会读到别人 push 的指令与隐藏状态 → 提示词互相污染，记录数据对不上。
        //   锁覆盖「隐藏楼层 → push 指令 → 宏覆盖 → 应用预设 → Generate dryRun → 全部还原」，
        //   网络发送阶段在锁释放之后，不占锁。
        presetLockReleaseFn = await acquirePresetLock();
        // 记录需要临时隐藏的楼层及原 is_system 值
        // 隐藏起点（hideStart）规则（用户拍板，2026-08-17）：
        //   - 目标楼层为 user 消息 → 隐藏 truncateToMesId+1 .. 末尾（现状）
        //   - 目标楼层为非 user 消息 → 保留紧邻的下一条（通常为 user 后续输入），隐藏 truncateToMesId+2 .. 末尾
        //   - 边界：目标楼层为非 user 且为最后一层 → 无后续楼层可保留，不隐藏；组装后生成指令直接走兜底 push
        let forceFallbackPush = false;
        let lastUserSearchUpper = (typeof truncateToMesId === 'number' && truncateToMesId >= 0) ? truncateToMesId : -1;
        const replaceChatWithText = (typeof options.replaceChatWithText === 'string' && options.replaceChatWithText.trim())
            ? options.replaceChatWithText
            : '';
        const recentFloors = replaceChatWithText ? 0 : (Number(options.recentFloors) || 0);
        const floorWindow = (!replaceChatWithText && recentFloors > 0)
            ? computePipelineVisibleFloorWindow(chat, truncateToMesId, recentFloors)
            : null;

        if (replaceChatWithText && Array.isArray(chat)) {
            for (let i = 0; i < chat.length; i++) {
                if (!chat[i]) continue;
                hiddenBackup.push({ index: i, wasSystem: !!chat[i].is_system });
                chat[i].is_system = true;
            }
            pushedSyntheticStory = {
                name: options.syntheticStoryName || 'Assistant',
                is_user: false,
                is_system: false,
                mes: replaceChatWithText,
                send_date: Date.now(),
            };
            chat.push(pushedSyntheticStory);
            forceFallbackPush = true;
            lastUserSearchUpper = -1;
            debugLog(LOG_TAG, `pipeline 启用番外独占上下文：临时隐藏 ${hiddenBackup.length} 条聊天楼层，仅注入番外正文（len=${replaceChatWithText.length}）`);
        } else if (floorWindow?.bounded && Array.isArray(chat)) {
            forceFallbackPush = floorWindow.forceFallbackPush;
            lastUserSearchUpper = floorWindow.lastUserSearchUpper;
            for (const idx of floorWindow.hideBeforeIndices) {
                if (!chat[idx]) continue;
                hiddenBackup.push({ index: idx, wasSystem: !!chat[idx].is_system });
                chat[idx].is_system = true;
            }
            for (let i = floorWindow.hideAfterStart; i < chat.length; i++) {
                if (!chat[i]) continue;
                hiddenBackup.push({ index: i, wasSystem: !!chat[i].is_system });
                chat[i].is_system = true;
            }
            debugLog(LOG_TAG, `pipeline 按最近 ${recentFloors} 层裁剪可见楼层：保留 [${floorWindow.keepIndices.join(',')}]，临时隐藏 ${hiddenBackup.length} 层`);
        } else if (typeof truncateToMesId === 'number' && truncateToMesId >= 0 && Array.isArray(chat)) {
            const targetMsg = chat[truncateToMesId];
            const targetIsUser = targetMsg ? (!!targetMsg.is_user || targetMsg.role === 'user') : false;
            let hideStart = truncateToMesId + 1;
            if (targetMsg && !targetIsUser) {
                if (truncateToMesId < chat.length - 1) {
                    hideStart = truncateToMesId + 2;
                    lastUserSearchUpper = truncateToMesId + 1;
                    debugLog(LOG_TAG, `目标楼层 ${truncateToMesId} 为非 user，保留第 ${truncateToMesId + 1} 层，从 ${hideStart} 开始隐藏`);
                } else {
                    forceFallbackPush = true;
                    debugLog(LOG_TAG, `目标楼层 ${truncateToMesId} 为非 user 且为最后一层，不隐藏，组装后走兜底 push`);
                }
            }
            for (let i = hideStart; i < chat.length; i++) {
                if (!chat[i]) continue;
                hiddenBackup.push({ index: i, wasSystem: !!chat[i].is_system });
                chat[i].is_system = true;
            }
            if (hiddenBackup.length > 0) {
                debugLog(LOG_TAG, `临时隐藏 ${hiddenBackup.length} 条楼层（${hideStart}..${chat.length - 1}）`);
            }
        }

        // push 模式：生成指令作为最后一条消息（临时，生成完 pop）。
        // ⚠️ 2026-08-18 用户拍板：组装后「补末尾」兜底也改为 push 到 chat 末尾（复用 pushpop 机制）。
        //   chat.push 是 push 到真实 chat 数组末尾（所有楼层最后一条后面），组装时 ST 过滤 !is_system，
        //   pushed 消息 is_system falsy → 成为组装数组最后一条（紧跟在截断区最后一条=目标楼层后）；
        //   finally pop() 还原且不保存 → 安全。push 是「截断 chat 的最后一条之后」而非「真的所有楼层最后一条之后」。
        const shouldPush = (pushAsLastUser || forceFallbackPush) && quietPrompt && typeof quietPrompt === 'string' && quietPrompt.trim();
        pushedUserMessage = shouldPush ? _buildPushedMessage(quietPrompt, name1) : null;
        if (pushedUserMessage && Array.isArray(chat)) {
            chat.push(pushedUserMessage);
            debugLog(LOG_TAG, `已临时 push 生成指令 user 消息（第 ${chat.length - 1} 层）${forceFallbackPush ? '（非 user 末层兜底）' : ''}`);
        }

        // 组装前提取「最新 user 消息」的原文（lastUserMes），供组装后定位替换。
        // 组装后数组不保留 identifier/name（实测 getChat() 不输出 name），用 content 包含 lastUserMes 匹配。
        // 搜索上界 = lastUserSearchUpper（与隐藏楼层一致：非 user 目标楼层时纳入保留的下一层）
        let lastUserMes = '';
        if (Array.isArray(chat) && lastUserSearchUpper >= 0) {
            const upper = Math.min(lastUserSearchUpper, chat.length - 1);
            for (let i = upper; i >= 0; i--) {
                const m = chat[i];
                if (m && m.is_user && !m.is_system) {
                    lastUserMes = m.mes || '';
                    break;
                }
            }
        }
        debugLog(LOG_TAG, lastUserMes
            ? `组装前最新 user 消息（index≤${lastUserSearchUpper >= 0 ? lastUserSearchUpper : 'end'}）：` + lastUserMes.slice(0, 200)
            : `组装前未找到最新 user 消息（index≤${lastUserSearchUpper >= 0 ? lastUserSearchUpper : 'end'}）`);

        // 宏展开前覆盖 {{lastUserMessage}} 宏（push 未开启时无条件覆盖）。
        // 原理：MacrosParser.registerMacro 的宏进 envMacros，在 ST 内置 postEnvMacros 之前展开 → 覆盖生效；
        // 组装后 unregisterMacro 恢复 ST 内置。此时 quiet_prompt 一律传空（生成指令由宏展开/后续手动补末尾承载）。
        // ⚠️ ST 弃用说明（2026-08-18 调研）：MacrosParser.registerMacro/unregisterMacro 被标记 deprecated，
        //   推荐 macros.registry.registerMacro（scripts/macros/macro-system.js）或 substituteParams({dynamicMacros})。
        //   但当前 ST 版本（本项目）无 macro-system.js、无 macros.registry，substituteParams 在 public/script.js:2225 导出。
        //   → 弃用警告仅是未来兼容提示，当前版本 registerMacro 功能完全正常，**暂不改**；
        //   待 ST 升级到含 macro-system.js 的版本后再适配（改后需同步 unregisterMacro 调用）。
        overrideLastUser = !shouldPush && quietPrompt && typeof quietPrompt === 'string' && quietPrompt.trim();
        if (overrideLastUser) {
            MacrosParser.registerMacro('lastUserMessage', () => quietPrompt);
            debugLog(LOG_TAG, '已覆盖 {{lastUserMessage}} 宏为生成指令（宏展开前替换）');
        }

            // dryRun 组装完整提示词：Generate('quiet', opts, true) 只组装不发请求、不锁发送按钮
            // → 走 ST 原生 coreChat（正则/文件/宏/世界书/预设全保留）
            // → quiet_prompt 一律传空：生成指令由「宏覆盖展开」或「组装后手动补末尾 user」承载，
            //   不依赖 ST 的 system 身份 quietPrompt（避免身份/位置不可控）。
            const effectiveQuietPrompt = ''; // 生成指令全部走宏替换或组装后补末尾
            debugLog(LOG_TAG, `dryRun 组装提示词，模式: ${shouldPush ? 'push-user' : (overrideLastUser ? 'macro-replace' : 'no-prompt')}，指令长度: ${quietPrompt?.length ?? 0}`);

            // JSDoc 类型标注：仅写 `let = null` 会被推断为 null 字面量，Array.isArray 收窄失效（全线报「可能为 null」）
            /** @type {Array|null} */
            let assembledChat = null;
            const promptHandler = (eventData) => {
                if (Array.isArray(eventData.chat)) {
                    assembledChat = eventData.chat;
                    capture.prompt = eventData.chat.map(m => ({ ...m }));
                    // 实时推送捕获到的提示词（阶段 2：生成中面板显示「实际发送」）
                    options.onPrompt?.(capture.prompt);
                }
            };
            // ⚠️ 提示词捕获器必须在持锁之后再注册：CHAT_COMPLETION_PROMPT_READY 是全局事件，
            //   若在等锁期间注册，别的并发任务组装完成时会把本任务的 once 先触发掉（随即失效），
            //   于是本次拿到的是别人的提示词 → 同楼层并发生成的多条记录「发送内容」一模一样。
            eventSource.once(event_types.CHAT_COMPLETION_PROMPT_READY, promptHandler);
            if (PRESET_APPLY_MODE === 'oaiSettings') {
                // 路 a：临时写 oai_settings。防落盘：进入窗口前取消一次已排队的 debounced 设置保存，
                //   避免它在「临时预设已写入 oai_settings」的窗口内 flush（ST 的 saveSettings 直接序列化
                //   实时 oai_settings，见 script.js:7047-7072）。被取消的改动不会丢：restore 后会由
                //   _healSettingsAfterPresetWindow 用「还原后的值 + 其它未落盘改动」立即重存。
                if (presetName) {
                    try {
                        cancelDebounce(saveSettingsDebounced);
                    } catch (e) {
                        debugLog(LOG_TAG, '取消待落盘的 debounced 保存失败（忽略）:', e);
                    }
                }
                // 临时应用指定 ST OpenAI 预设（presetName）→ dryRun 组装用该预设的 prompts/prompt_order/上下文设置
                // ⚠️ 只影响组装：组装完成后立即恢复（提前清理块），finally 兜底；不触发 OAI_PRESET_CHANGED 事件
                presetBackup = _applyPresetForAssembly(presetName);
            } else {
                // 路 b：只换 promptManager.serviceSettings 引用，oai_settings 全程不动（无需防落盘）
                presetPmBackup = _applyPresetForAssemblyViaPromptManager(presetName);
            }

            await Generate('quiet', { quiet_prompt: effectiveQuietPrompt, force_name2: true }, true);

            // 组装失败兜底：dryRun 未捕获到组装结果（如用户把 ST 其他内容全关、无角色/世界书等）
            // → 自行构造最小可用数组：真实 chat 0..truncateToMesId 楼层转 {role,content} + 末尾生成指令消息
            if (!Array.isArray(assembledChat) || assembledChat.length === 0) {
                warnLog(LOG_TAG, '提示词组装失败（未捕获到组装结果），改用自行构造数组发送');
                assembledChat = _buildFallbackChat(truncateToMesId, quietPrompt, fallbackPromptRole, shouldPush, replaceChatWithText);
                capture.prompt = assembledChat.map(m => ({ ...m }));
                options.onPrompt?.(capture.prompt);
            }

            // 打印组装后数组结构（诊断用）：一次性打印整个对象（debugLog 可展开对象）
            try {
                debugLog(LOG_TAG, `组装后数组（共 ${assembledChat.length} 条）:`, assembledChat);
            } catch (e) {
                errorLog(LOG_TAG, '打印组装后数组失败:', e);
            }

            // 组装后替换「最新 user 消息」本体（与宏替换并存）。
            // 策略：筛选 role==='user' 的消息，找 content 包含「组装前最新 user 原文」的：
            //   - 恰好 1 条 → 在该消息内部把 lastUserMes 子串替换为生成指令（保留正则加工的其他内容）
            //   - 0 条或多条、或组装前未提取到 lastUserMes → 无法唯一命中 → 把 quietPrompt 补回数组末尾作为最后 user 消息
            // ⚠️ 2026-08-18：非 user 目标楼层为最后一层（forceFallbackPush）已由 pushpop（chat.push）承载，
            //   组装数组天然含该消息，此处不再重复 push；普通兜底（替换无法唯一命中）保持组装后 push。
            if (overrideLastUser) {
                const canMatch = lastUserMes && typeof lastUserMes === 'string' && lastUserMes.trim();
                // 筛选含 lastUserMes 的 user 消息，记录「消息条数 + 每条内的命中次数」
                const userMsgs = canMatch
                    ? assembledChat.filter(msg => msg && msg.role === 'user' && typeof msg.content === 'string' && msg.content.includes(lastUserMes))
                    : [];
                // 有效替换需：恰好 1 条消息 且 该条内只命中 1 次
                // （若单条内命中多次 → lastUserMes 太短/通用，替换会把所有出现都换掉，结果不对 → 走兜底）
                const singleCount = userMsgs.length === 1
                    ? userMsgs[0].content.split(lastUserMes).length - 1
                    : 0;
                if (userMsgs.length === 1 && singleCount === 1) {
                    const target = userMsgs[0];
                    const idx = assembledChat.indexOf(target);
                    const before = target.content;
                    target.content = target.content.split(lastUserMes).join(quietPrompt);
                    // 同步更新 capture.prompt（它是替换前的浅拷贝，面板显示会旧）
                    if (Array.isArray(capture.prompt) && capture.prompt[idx]) {
                        capture.prompt[idx] = { ...capture.prompt[idx], content: target.content };
                    }
                    debugLog(LOG_TAG, `替换唯一命中 user 消息 index=${idx}：`);
                    debugLog(LOG_TAG, `  替换前 content（len=${before.length}）:`, before.slice(0, 300));
                    debugLog(LOG_TAG, `  替换后 content（len=${target.content.length}）:`, target.content.slice(0, 300));
                } else {
                    // 兜底：quietPrompt 作为最后一条消息补回数组末尾（角色可配置，默认 user）
                    assembledChat.push({ role: fallbackPromptRole, content: quietPrompt });
                    capture.prompt.push({ role: fallbackPromptRole, content: quietPrompt });
                    debugLog(LOG_TAG, `命中消息 ${userMsgs.length} 条、单条命中 ${singleCount} 次（期望1条×1次，canMatch=${!!canMatch}），兜底：quietPrompt 补为最后 ${fallbackPromptRole} 消息`);
                }
            }

            // 组装完成 → 立即还原临时隐藏的楼层（发送阶段 chat 已是原状，避免其他代码读到隐藏态）
            // 原 is_system 值精确恢复（原来就隐藏的楼层保持隐藏）
            for (const { index, wasSystem } of hiddenBackup) {
                if (chat[index]) chat[index].is_system = wasSystem;
            }
            hiddenRestored = true; // 标记已还原，finally 据此跳过（避免重复还原）
            if (hiddenBackup.length > 0) {
                debugLog(LOG_TAG, `组装完成已还原 ${hiddenBackup.length} 条临时隐藏楼层`);
            }

            // ⚠️ 组装完成即弹出临时 push 的生成指令消息：此后发送只用 assembledChat 数组，不再读 chat，
            //   无需让 push 消息在 chat 末尾停留整个发送期（缩短 chat 污染窗口；finally 据此跳过）。
            if (pushedUserMessage) {
                // ⚠️ 按对象引用弹出（_popPushedMessage），正常路径走位置+引用、异常/并发改动 chat 走引用兜底，杜绝残留脏楼层；移除成功才置 pushedPopped。
                if (_popPushedMessage(pushedUserMessage)) {
                    pushedPopped = true;
                    debugLog(LOG_TAG, '组装完成已弹出临时 push 的生成指令 user 消息');
                }
            }
            if (pushedSyntheticStory && !syntheticPopped) {
                if (_popPushedMessage(pushedSyntheticStory)) {
                    syntheticPopped = true;
                    debugLog(LOG_TAG, '组装完成已弹出临时注入的番外正文消息');
                }
            }
            if (pushedPopped && !swipeRefreshed) {
                try {
                    showSwipeButtons();
                    swipeRefreshed = true;
                } catch (err) {
                    debugLog(LOG_TAG, `组装完成后补刷 swipe 箭头失败（忽略）:`, err);
                }
            }

            // ⚠️ 组装完成即恢复 {{lastUserMessage}} 宏：宏只在 Generate dryRun 组装期间被消费，
            //   组装后替换/发送都基于 assembledChat 数组，不再经宏系统 → 提前还原缩短宏覆盖窗口
            //   （发送期间其他代码读 {{lastUserMessage}} 恢复 ST 内置；finally 据此跳过）。
            if (overrideLastUser && !macroRestored) {
                MacrosParser.unregisterMacro('lastUserMessage');
                macroRestored = true; // 标记已还原，finally 据此跳过（避免重复 unregister）
                debugLog(LOG_TAG, '组装完成已恢复 {{lastUserMessage}} 宏');
            }

            // ⚠️ 组装完成即恢复临时应用的 ST OpenAI 预设：预设只在 dryRun 组装期间被消费，
            //   组装后替换/发送都不再读 oai_settings → 提前恢复缩短污染窗口（finally 据此跳过）。
            if (!presetRestored) {
                if (presetPmBackup) _restorePresetFromPromptManager(presetPmBackup);
                else _restorePresetForAssembly(presetBackup);
                presetRestored = true; // 标记已恢复，finally 据此跳过（避免重复恢复）
                // 防落盘（仅路 a）：窗口期若有保存 flush 过，settings.json 已是临时预设的脏值 → 用还原值立即重存
                // （此刻仍持锁、oai_settings 已还原，序列化瞬间不会落在别人的窗口里）
                _healSettingsAfterPresetWindow(PRESET_APPLY_MODE === 'oaiSettings' && !!presetName);
                // ⚠️ 2026-08-27 临界区结束：restore 成功后立即释放单飞锁，让下一个并发生成进入。
                if (!presetLockReleased) {
                    presetLockReleaseFn?.();
                    presetLockReleaseFn = null;
                    presetLockReleased = true;
                }
            }
            // ⚠️ 2026-08-28：仅路 a 需要回刷（路 b 不写 oai_settings，ST dryRun 也不重绘）
            if (!presetUiRefreshed) {
                _refreshPromptManagerAfterPresetRestore(!!presetBackup);
                presetUiRefreshed = true;
            }

            // 续写模式（照搬 ST 正文「继续」机制，默认 continue_prefill=false 的 nudge 法）：
            //   - 追加 continue_postfix 后缀到截断文本末尾，作为 assistant 续写种子
            //   - 末尾再跟一条 system 的 continue_nudge 提示（默认「继续上一条、勿重复原文」）
            //   ⚠️ 顺序（按实测 ST 发送的末两条）：先 assistant，后 system（system 是最后一条）
            //   → 不依赖模型「预填充/assistant 引导」能力，ST 即靠此在部分不支持预填充的模型上也能续写。
            //   → 模型只返回续写片段，拼接由调用方（moduleAiGenerator）把 prefix+结果写回原版本。
            if (typeof continuePrefix === 'string' && continuePrefix) {
                const continuePostfix = oai_settings?.continue_postfix ?? ' ';
                // ⚠️ nudge 宏展开对齐 ST：ST 用 substituteParamsExtended + 额外变量 lastChatMessage（=被续写消息）。
                //   普通 substituteParams 不认识 {{lastChatMessage}}，先手动展开它，其余交给 ST 全套宏展开。
                let continueNudge = oai_settings?.continue_nudge_prompt ?? '[Continue your last message without repeating its original content.]';
                try {
                    if (continueNudge.includes('{{lastChatMessage}}')) {
                        continueNudge = continueNudge.split('{{lastChatMessage}}').join(continuePrefix);
                    }
                    continueNudge = substituteParams(continueNudge);
                } catch (e) {
                    errorLog(LOG_TAG, '续写 nudge 宏展开失败（用原文）:', e);
                }
                const seed = continuePrefix + continuePostfix;
                // 先 assistant 续写种子，再 system nudge（末尾）
                assembledChat.push({ role: 'assistant', content: seed });
                assembledChat.push({ role: 'system', content: continueNudge });
                capture.prompt.push({ role: 'assistant', content: seed });
                capture.prompt.push({ role: 'system', content: continueNudge });
                debugLog(LOG_TAG, `续写模式：注入 assistant 续写种子 + 末尾 system continue_nudge（seed长度 ${seed.length}，nudge=${JSON.stringify(continueNudge)}，postfix=${JSON.stringify(continuePostfix)}）`);
            }

            // 自己发送（customApi 拦截在 sendOpenAIRequest 内部生效；不锁 ST 发送按钮）
            // 调试拦截：提示词已组装完成（capture.prompt 已捕获），不真正发送，返回占位响应
            if (configManager.isAiSendIntercepted()) {
                debugLog(LOG_TAG, `调试拦截：pipeline 模式不发送（已组装 ${assembledChat.length} 条），返回占位响应`);
                return INTERCEPT_MOCK_RESPONSE;
            }
            debugLog(LOG_TAG, `自行 sendOpenAIRequest，消息数: ${assembledChat.length}`);
            const abortController = new AbortController();
            // 暴露中止能力（调试面板「中止」按钮用）
            options.onAbort?.(() => abortController.abort());
            // ⚠️ 续写模式必须发 type='continue'：该后端据此把末尾 assistant 当「待继续」；发 normal 会被当普通生成 → 空返回。
            const sendType = (typeof continuePrefix === 'string' && continuePrefix) ? 'continue' : 'normal';
            const responseData = await sendWithSettingsInterceptor({
                customApi: options.customApi,
                capture,
                options,
                send: () => sendOpenAIRequest(sendType, assembledChat, abortController.signal),
                getExpectedMessages: () => assembledChat,
            });

            // 解析响应：流式（async generator）与非流式（对象/字符串）
            let resultText = '';
            // 流式：sendOpenAIRequest 返回 async function*，调用得 generator，需 for await 累积 text
            if (typeof responseData === 'function' || (responseData && typeof responseData[Symbol.asyncIterator] === 'function')) {
                const gen = typeof responseData === 'function' ? responseData() : responseData;
                for await (const chunk of gen) {
                    if (typeof chunk?.text === 'string' && chunk.text) {
                        resultText = chunk.text; // 每次 chunk 是累计文本，取最后
                        // 流式增量推送（阶段 2：调试面板实时更新）
                        options.onStream?.(chunk.text);
                    }
                }
            } else if (responseData && typeof responseData === 'object') {
                if (typeof responseData.content === 'string') {
                    resultText = responseData.content;
                } else if (responseData.choices?.[0]?.message?.content) {
                    resultText = responseData.choices[0].message.content;
                } else if (responseData.choices?.[0]?.text) {
                    resultText = responseData.choices[0].text;
                }
            } else if (typeof responseData === 'string') {
                resultText = responseData;
            }
            infoLog(LOG_TAG, `sendOpenAIRequest 返回，文本长度: ${resultText.length}`);
            return resultText;
        } finally {
            // 恢复 {{lastUserMessage}} 宏（宏替换模式）：仅当组装完成前尚未还原（含异常/中止早退路径）
            if (overrideLastUser && !macroRestored) {
                MacrosParser.unregisterMacro('lastUserMessage');
                macroRestored = true;
                debugLog(LOG_TAG, '已恢复 {{lastUserMessage}} 宏');
            }
            // 弹出临时 push 的 user 消息：仅当组装完成前尚未弹出（含异常/中止早退路径）
            // ⚠️ 用 _popPushedMessage 按对象引用弹出：正常路径走位置+引用、异常路径走引用兜底，
            //   即使 await Generate 等异步窗口导致临时消息不在 chat[last] 也能可靠移除，杜绝残留脏楼层。
            if (!pushedPopped && _popPushedMessage(pushedUserMessage)) {
                pushedPopped = true;
                debugLog(LOG_TAG, '已弹出临时 push 的生成指令 user 消息');
            }
            if (pushedSyntheticStory && !syntheticPopped && _popPushedMessage(pushedSyntheticStory)) {
                syntheticPopped = true;
                debugLog(LOG_TAG, '已弹出临时注入的番外正文消息');
            }
            // 还原临时隐藏的楼层：仅当组装完成前尚未还原（含异常/中止早退路径）
            if (!hiddenRestored) {
                for (const { index, wasSystem } of hiddenBackup) {
                    if (chat[index]) chat[index].is_system = wasSystem;
                }
                if (hiddenBackup.length > 0) {
                    debugLog(LOG_TAG, `已还原 ${hiddenBackup.length} 条临时隐藏的楼层`);
                }
                hiddenRestored = true;
            }
            // 恢复临时应用的 ST OpenAI 预设：仅当组装完成前尚未恢复（含异常/中止早退路径）
            if (!presetRestored) {
                if (presetPmBackup) _restorePresetFromPromptManager(presetPmBackup);
                else _restorePresetForAssembly(presetBackup);
                presetRestored = true;
                // 防落盘（仅路 a）：异常早退路径同样自愈（窗口期可能已有保存落地）
                _healSettingsAfterPresetWindow(PRESET_APPLY_MODE === 'oaiSettings' && !!presetName);
                // ⚠️ 2026-08-27 异常早退路径同样释放单飞锁，避免死锁（后续生成永久阻塞在 acquire）。
                if (!presetLockReleased) {
                    presetLockReleaseFn?.();
                    presetLockReleaseFn = null;
                    presetLockReleased = true;
                }
            }
            // 异常早退路径同样强制重绘（仅路 a：路 b 不写 oai_settings，ST 的 dryRun 路径也不会重绘，
            // 回刷只会把 PromptManager 整块重建 → 闪烁/性能浪费，故跳过）
            if (!presetUiRefreshed) {
                _refreshPromptManagerAfterPresetRestore(!!presetBackup);
                presetUiRefreshed = true;
            }
            // ⚠️ 强制补刷 swipe 箭头（方案B，2026-08-23）：pipeline 曾临时 push 过 is_user:true 指令消息到
            //   chat[last]（本函数 L384-386）。无论何时弹出，期间任何 showSwipeButtons() 读到 chat[last].is_user
            //   都会让最后一条消息的 swipe 箭头消失且不恢复。此处所有清理（pop/还原楼层/宏）已完成后，
            //   chat[last] 必然恢复为非 user → 再调一次 showSwipeButtons() 把所有箭头兜底刷回来。
            //   仅当本次调用确实 push 过指令消息（pushedUserMessage 非空）才需要补刷，避免无谓触发 ST UI。
            if (pushedUserMessage && !swipeRefreshed) {
                try {
                    showSwipeButtons();
                    swipeRefreshed = true;
                } catch (err) {
                    debugLog(LOG_TAG, `补刷 swipe 箭头失败（忽略）:`, err);
                }
            }
        }
    },

    /**
     * 触发 debug 事件
     */
    _emitDebug(debugInfo) {
        const event = new CustomEvent('continuity-core:ai-debug', {
            detail: {
                timestamp: new Date().toISOString(),
                ...debugInfo,
            },
        });
        document.dispatchEvent(event);
        debugLog(LOG_TAG, 'AI 调用完成，debug 事件已触发');
    },
};

export default aiCaller;
