// src/builtins/modules/index.js
// 统一内置基础模块注册表（零 ST 依赖）。
// 提供通用、轻量、零 IP 污染的基础模块模板（sum / item / msg / world / env / task / event / fog），
// 并提供「内置 / 自定义」分组及安全合并辅助函数。

import { getNextOrdersForNewModule, isModuleArchived } from '../../config/moduleIdentityCore.js';

export const BUILTIN_MODULES_REGISTRY_VERSION = 4;

const CARD_STYLE_ITEM = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border:1px solid rgba(128,128,128,0.25);border-radius:8px;margin:4px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;"><strong>{{name}}</strong><span style="opacity:0.7;">{{type}} · {{status}}</span></div>',
    '  <div style="opacity:0.9;">{{desc}}</div>',
    '  <div style="opacity:0.7;font-size:11px;">持有：{{own}}｜位置：{{loc}}｜{{time}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_MSG = [
    '<div style="font-size:12px;line-height:1.45;padding:4px 8px;border:1px solid rgba(128,128,128,0.22);border-radius:8px;margin:3px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;font-size:11px;opacity:0.75;"><strong>{{sender}}</strong><span>{{plat}} {{grp}} {{dm}} · {{time}}</span></div>',
    '  <div style="margin-top:2px;">{{cont}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_WORLD = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border-left:2.5px solid rgba(14,165,233,0.65);border-radius:0 6px 6px 0;margin:4px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;"><strong>{{domain}}</strong><span style="opacity:0.75;">{{status}} · {{time}}</span></div>',
    '  <div style="opacity:0.9;">现状：{{state}}</div>',
    '  <div style="opacity:0.8;font-size:11px;">限制：{{limit}}｜趋势：{{trend}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_ENV = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border:1px solid rgba(128,128,128,0.28);border-radius:8px;margin:6px 0;color:inherit;">',
    '  <div style="font-weight:600;margin-bottom:2px;">{{loc}} · {{area}}</div>',
    '  <div style="opacity:0.85;">{{time}}｜{{season}} · {{weather}} {{temp}}</div>',
    '  <div style="opacity:0.8;margin-top:2px;">在场：{{char}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_TASK = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border:1px solid rgba(128,128,128,0.25);border-radius:8px;margin:4px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;"><strong>{{id}}</strong><span style="opacity:0.75;">{{status}}</span></div>',
    '  <div style="opacity:0.9;">{{desc}}</div>',
    '  <div style="opacity:0.72;font-size:11px;">相关：{{char}}｜{{time}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_EVENT = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border:1px solid rgba(128,128,128,0.25);border-radius:8px;margin:4px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;"><strong>{{title}}</strong><span style="opacity:0.75;">{{status}}</span></div>',
    '  <div style="opacity:0.9;">{{desc}}</div>',
    '  <div style="opacity:0.75;font-size:11px;">进展：{{progress}}｜相关：{{char}}｜{{time}}</div>',
    '</div>',
].join('\n');

const CARD_STYLE_FOG = [
    '<div style="font-size:12px;line-height:1.5;padding:6px 10px;border-left:2.5px solid rgba(139,92,246,0.65);border-radius:0 6px 6px 0;margin:4px 0;color:inherit;">',
    '  <div style="display:flex;justify-content:space-between;gap:8px;"><strong>{{topic}}</strong><span style="opacity:0.75;">{{type}} · {{status}}</span></div>',
    '  <div style="opacity:0.9;">真相：{{truth}}</div>',
    '  <div style="opacity:0.82;font-size:11px;">知情：{{aware}}｜误解：{{misread}}｜未知：{{blind}}</div>',
    '  <div style="opacity:0.75;font-size:11px;">风险：{{risk}}｜{{time}}</div>',
    '</div>',
].join('\n');

function mkVar(overrides = {}) {
    return {
        name: '',
        displayName: '',
        compatibleVariableNames: '',
        description: '',
        usagePrompt: '',
        enabled: true,
        isIdentifier: false,
        isBackupIdentifier: false,
        keepFull: false,
        isHideCondition: false,
        hideConditionValues: '',
        isNormalize: false,
        customStyles: '',
        ...overrides,
    };
}

function deepFreeze(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    Object.freeze(obj);
    for (const val of Object.values(obj)) {
        if (val && typeof val === 'object' && !Object.isFrozen(val)) {
            deepFreeze(val);
        }
    }
    return obj;
}

/** 内置基础模块模板注册表（通用、轻量、零 IP，顺序：sum / item / msg / world / env / task / event / fog） */
export const BUILTIN_MODULES = deepFreeze([
    {
        id: 'mod_builtin_sum',
        builtinKey: 'sum',
        name: 'sum',
        displayName: '记忆日志',
        compatibleModuleNames: '',
        order: 0,
        promptOrder: 0,
        displayOrder: 0,
        enabled: true,
        archived: false,
        prompt: '对本轮已发生的关键剧情进行客观、凝练的摘要记录，供后续时间线与长期记忆检索使用。',
        timingPrompt: '每轮正文结束后输出 1 条。',
        contentPrompt: '严禁臆测未发生的事；用简明第三人称概括核心事件与关键细节。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'full',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'specified',
        itemMin: 1,
        itemMax: 1,
        timeReferenceStandard: true,
        isExternalDisplay: false,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: '',
        variables: [
            mkVar({ name: 'time', displayName: '时间', description: '本轮事件对应的标准时间' }),
            mkVar({ name: 'loc', displayName: '地点', description: '本轮主要发生地点' }),
            mkVar({ name: 'weather', displayName: '天气', description: '本轮天气（无变化可略）' }),
            mkVar({ name: 'char', displayName: '参与角色', description: '本轮实际出场的角色' }),
            mkVar({ name: 'event', displayName: '事件摘要', description: '客观总结本轮发生的主要事件' }),
            mkVar({ name: 'key', displayName: '关键点', description: '值得长期记住的承诺、物品变动或伏笔线索' }),
        ],
    },
    {
        id: 'mod_builtin_item',
        builtinKey: 'item',
        name: 'item',
        displayName: '物品',
        compatibleModuleNames: '',
        order: 1,
        promptOrder: 1,
        displayOrder: 1,
        enabled: true,
        archived: false,
        prompt: '增量记录对剧情有意义的重要物品、道具、信物或关键物件的获得、转移、状态变化与归档。',
        timingPrompt: '仅在重要物品新增、易主、损坏、消耗或归档时输出变更条目。',
        contentPrompt: '无需记录随处可见且无剧情意义的普通杂物；彻底消耗或不再需要的物品可将 status 设为 archived。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'incremental',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_ITEM,
        variables: [
            mkVar({ name: 'id', displayName: 'ID', description: '物品唯一短标识', isIdentifier: true }),
            mkVar({ name: 'name', displayName: '名称', description: '物品名称', isBackupIdentifier: true }),
            mkVar({ name: 'own', displayName: '持有者', description: '当前持有该物品的角色或无主' }),
            mkVar({ name: 'type', displayName: '类型', description: '道具/武器/信物/证件/消耗品等' }),
            mkVar({ name: 'desc', displayName: '描述', description: '外观、特征或功能说明' }),
            mkVar({ name: 'loc', displayName: '位置', description: '存放或遗留位置' }),
            mkVar({ name: 'time', displayName: '更新时间', description: '最近一次变动的时间' }),
            mkVar({
                name: 'status',
                displayName: '状态',
                description: '持有中/遗失/损坏/已消耗/archived 等',
                isHideCondition: true,
                hideConditionValues: 'archived,归档',
            }),
        ],
    },
    {
        id: 'mod_builtin_msg',
        builtinKey: 'msg',
        name: 'msg',
        displayName: '消息',
        compatibleModuleNames: '',
        order: 2,
        promptOrder: 2,
        displayOrder: 2,
        enabled: true,
        archived: false,
        prompt: '记录角色的线上聊天消息（文字、语音、转账、定位、通话等），保持符合角色性格的自然表达。遵守认知边界：只有成员能看到对应会话内容。',
        timingPrompt: '正文中出现线上消息、通话或转账等互动时在对应位置插入。',
        contentPrompt: '避免生硬长段落，可拆分为自然的多条短消息。',
        positionPrompt: '',
        outputPosition: 'body',
        outputMode: 'full',
        retainLayers: -1,
        retainMode: 'count',
        retainCount: 30,
        retainGroupBy: 'sender',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: false,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_MSG,
        variables: [
            mkVar({ name: 'sender', displayName: '发送', description: '发送方名称或账号' }),
            mkVar({ name: 'time', displayName: '时间', description: '消息发送时间' }),
            mkVar({ name: 'type', displayName: '类型', description: 'text/voice/img/money/loc/call/file，默认为 text' }),
            mkVar({ name: 'cont', displayName: '内容', description: '消息正文内容' }),
            mkVar({ name: 'plat', displayName: '平台', description: '聊天平台名称' }),
            mkVar({ name: 'dm', displayName: '私聊', description: '私聊接收方（非私聊可留空）' }),
            mkVar({ name: 'grp', displayName: '群组', description: '群聊名称（非群聊可留空）' }),
            mkVar({ name: 'mems', displayName: '成员', description: '会话可见成员列表，逗号分隔' }),
        ],
    },
    {
        id: 'mod_builtin_world',
        builtinKey: 'world',
        name: 'world',
        displayName: '世界状态',
        compatibleModuleNames: '',
        order: 3,
        promptOrder: 3,
        displayOrder: 3,
        enabled: true,
        archived: false,
        prompt: '增量追踪超越单次场景的中宏观环境与社会状态（区域秩序、机构运转、公共舆论、治安或资源格局），不混入单场景的瞬时天气与细节点位。',
        timingPrompt: '初始化时建立核心维度条目；仅当宏观状态发生实质变化时更新或新增，日常微调不输出。',
        contentPrompt: '作为场景氛围与行动条件的客观基准自然融入叙事，避免生硬播报设定。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'incremental',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_WORLD,
        variables: [
            mkVar({ name: 'id', displayName: 'ID', description: '世界状态条目唯一短标识', isIdentifier: true }),
            mkVar({ name: 'domain', displayName: '领域', description: '宏观维度名称，如区域状态/机构/舆论/治安' }),
            mkVar({ name: 'state', displayName: '现状', description: '当前客观现状描述' }),
            mkVar({ name: 'limit', displayName: '限制', description: '对行动造成的实质限制或便利（无则留空）' }),
            mkVar({ name: 'trend', displayName: '趋势', description: '当前演变趋势' }),
            mkVar({ name: 'time', displayName: '时间', description: '最近一次变动时间' }),
            mkVar({
                name: 'status',
                displayName: '状态',
                description: 'active/archived（该阶段结束或无后续影响时归档）',
                isHideCondition: true,
                hideConditionValues: 'archived,归档',
            }),
        ],
    },
    {
        id: 'mod_builtin_env',
        builtinKey: 'env',
        name: 'env',
        displayName: '环境信息',
        compatibleModuleNames: '',
        order: 4,
        promptOrder: 4,
        displayOrder: 4,
        enabled: true,
        archived: false,
        prompt: '记录当前场景的时空与环境信息，保持与最新正文一致。',
        timingPrompt: '每轮场景发生变化或进入新时段时输出当前最新状态。',
        contentPrompt: '仅填写已明确的地点、时间、季节、天气、气温与当前在场角色。',
        positionPrompt: '',
        outputPosition: 'body_dynamic',
        outputMode: 'full',
        retainLayers: 1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_ENV,
        variables: [
            mkVar({ name: 'loc', displayName: '地点', description: '当前具体场景或房间名称' }),
            mkVar({ name: 'area', displayName: '区域', description: '所在城市、建筑或大区' }),
            mkVar({ name: 'time', displayName: '时间', description: '当前剧情内日期与时刻' }),
            mkVar({ name: 'season', displayName: '季节', description: '当前季节' }),
            mkVar({ name: 'weather', displayName: '天气', description: '晴/阴/雨/雪等天气状况' }),
            mkVar({ name: 'temp', displayName: '气温', description: '大致体感或温度' }),
            mkVar({ name: 'char', displayName: '在场角色', description: '当前场景中实际在场的主要角色，逗号分隔' }),
        ],
    },
    {
        id: 'mod_builtin_task',
        builtinKey: 'task',
        name: 'task',
        displayName: '待办行程',
        compatibleModuleNames: '',
        order: 5,
        promptOrder: 5,
        displayOrder: 5,
        enabled: true,
        archived: false,
        prompt: '增量记录角色之间的约定、计划、待办事项与近期行程。',
        timingPrompt: '仅在出现新约定、进度变更、取消或完成时输出变更条目。',
        contentPrompt: '保持条目简明可追踪；已完成或失效的事项将 status 设为 completed 或 archived。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'incremental',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_TASK,
        variables: [
            mkVar({ name: 'id', displayName: 'ID', description: '待办唯一短标识', isIdentifier: true }),
            mkVar({ name: 'char', displayName: '相关角色', description: '涉及的角色' }),
            mkVar({ name: 'desc', displayName: '事项内容', description: '具体约定、行程或任务目标' }),
            mkVar({ name: 'time', displayName: '预定时间', description: '约定发生或截止的时间' }),
            mkVar({
                name: 'status',
                displayName: '状态',
                description: '进行中/待开始/completed/archived 等',
                isHideCondition: true,
                hideConditionValues: 'archived,completed,已完成,已解决,归档',
            }),
            mkVar({ name: 'log', displayName: '进展备注', description: '最近一次推进或变更记录' }),
        ],
    },
    {
        id: 'mod_builtin_event',
        builtinKey: 'event',
        name: 'event',
        displayName: '事件与伏笔',
        compatibleModuleNames: '',
        order: 6,
        promptOrder: 6,
        displayOrder: 6,
        enabled: true,
        archived: false,
        prompt: '增量追踪跨多轮推进的剧情事件、未解谜团与伏笔线索，避免长对话中遗忘。',
        timingPrompt: '仅在出现新线索/事件、阶段性进展或彻底收束时输出变更条目。',
        contentPrompt: '只记录正文明确呈现的事实与线索，不提前脑补结局；彻底完结后将 status 设为 archived 或 已完结。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'incremental',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_EVENT,
        variables: [
            mkVar({ name: 'id', displayName: 'ID', description: '事件/伏笔唯一短标识', isIdentifier: true }),
            mkVar({ name: 'title', displayName: '标题', description: '简短概括事件或伏笔名称', isBackupIdentifier: true }),
            mkVar({ name: 'char', displayName: '牵涉角色', description: '与该事件相关的角色' }),
            mkVar({ name: 'desc', displayName: '起因与详情', description: '客观描述事件或伏笔内容' }),
            mkVar({ name: 'progress', displayName: '当前进展', description: '目前已推进到的阶段或新发现的线索' }),
            mkVar({ name: 'time', displayName: '更新时间', description: '最近一次变动的时间' }),
            mkVar({
                name: 'status',
                displayName: '状态',
                description: '未解决/推进中/已完结/archived 等',
                isHideCondition: true,
                hideConditionValues: 'archived,已完结,归档',
            }),
        ],
    },
    {
        id: 'mod_builtin_fog',
        builtinKey: 'fog',
        name: 'fog',
        displayName: '认知边界',
        compatibleModuleNames: '',
        order: 7,
        promptOrder: 7,
        displayOrder: 7,
        enabled: true,
        archived: false,
        prompt: '严格隔离不同角色的认知边界，防止全知视角透视。统一追踪主动隐藏的秘密、信息差与误解假象，不混入纯主观情感评价。',
        timingPrompt: '仅当关键信息差、秘密或重大误解产生、扩散、变更或被揭穿时输出。',
        contentPrompt: '构思角色言行前须核对其认知区间：blind 对象严禁流露知情暗示；misread 对象基于错误认知反应；aware 对象受限于获知范围。',
        positionPrompt: '',
        outputPosition: 'after_body',
        outputMode: 'incremental',
        retainLayers: -1,
        retainMode: 'floor',
        retainCount: -1,
        retainGroupBy: '',
        retainLayerBasis: 'chat',
        sortPriority: 'auto',
        rangeMode: 'unlimited',
        itemMin: 0,
        itemMax: 1,
        timeReferenceStandard: false,
        isExternalDisplay: true,
        includeInModuleData: true,
        summaryMode: false,
        externalStyles: '',
        containerStyles: '',
        customStyles: CARD_STYLE_FOG,
        variables: [
            mkVar({ name: 'id', displayName: 'ID', description: '信息差条目唯一短标识', isIdentifier: true }),
            mkVar({ name: 'topic', displayName: '主题', description: '秘密或信息核心主题' }),
            mkVar({ name: 'type', displayName: '类型', description: '隐瞒秘密/误解错判/情报滞后' }),
            mkVar({ name: 'truth', displayName: '真相', description: '客观事实真相简述' }),
            mkVar({ name: 'aware', displayName: '知情', description: '明确知情者及获知范围' }),
            mkVar({ name: 'misread', displayName: '误解', description: '对外假象或特定角色的错误认知（无则留空）' }),
            mkVar({ name: 'blind', displayName: '隐瞒', description: '被刻意隐瞒或目前毫不知情的关键对象' }),
            mkVar({ name: 'risk', displayName: '风险', description: '一旦暴露或破局的实质后果' }),
            mkVar({ name: 'time', displayName: '时间', description: '最近一次变动时间' }),
            mkVar({
                name: 'status',
                displayName: '状态',
                description: 'active/exposed/archived（真相公开或无信息差时归档）',
                isHideCondition: true,
                hideConditionValues: 'archived,归档',
            }),
        ],
    },
]);

/**
 * 获取当前已注册的全部内置模块模板深拷贝副本
 * @returns {Array<Object>}
 */
export function getBuiltinModules() {
    return JSON.parse(JSON.stringify(BUILTIN_MODULES));
}

/**
 * 判断模块是否属于内置模块（仅依据显式 builtinKey，不按同名强行归类用户手写模块）
 * @param {Object} mod
 * @returns {boolean}
 */
export function isBuiltinModule(mod) {
    if (!mod || typeof mod !== 'object') return false;
    return typeof mod.builtinKey === 'string' && mod.builtinKey.trim().length > 0;
}

/**
 * 将模块列表按来源拆分为「内置模块」与「自定义模块」（保留原始相对顺序）
 * @param {Array<Object>} modules
 * @returns {{ builtinModules: Array<Object>, customModules: Array<Object> }}
 */
export function partitionModulesByOrigin(modules = []) {
    const builtinModules = [];
    const customModules = [];
    for (const mod of (Array.isArray(modules) ? modules : [])) {
        if (!mod || typeof mod !== 'object') continue;
        if (isBuiltinModule(mod)) builtinModules.push(mod);
        else customModules.push(mod);
    }
    return { builtinModules, customModules };
}

function findMatchingExistingModuleIndex(list, builtinMod) {
    // 优先匹配活跃（非归档）模块：支持 id / builtinKey / 同名匹配
    const activeIdx = list.findIndex(m => m && !isModuleArchived(m) && (
        (m.id && m.id === builtinMod.id)
        || (m.builtinKey && m.builtinKey === builtinMod.builtinKey)
        || String(m.name || '').trim() === builtinMod.name
    ));
    if (activeIdx >= 0) return activeIdx;
    // 若无活跃匹配，仅按 id / builtinKey 匹配已归档内置模块（避免覆盖用户归档的旧手写同名备份）
    return list.findIndex(m => m && isModuleArchived(m) && (
        (m.id && m.id === builtinMod.id)
        || (m.builtinKey && m.builtinKey === builtinMod.builtinKey)
    ));
}

/**
 * 检查当前模块列表中内置基础模块的覆盖状态（只读）
 * @param {Array<Object>} [existingModules=[]]
 * @returns {{ totalCount: number, existingCount: number, missingCount: number, existingNames: string[], missingNames: string[] }}
 */
export function inspectBuiltinModulesStatus(existingModules = []) {
    const list = Array.isArray(existingModules) ? existingModules : [];
    const builtins = getBuiltinModules();
    const existingNames = [];
    const missingNames = [];
    for (const b of builtins) {
        const idx = findMatchingExistingModuleIndex(list, b);
        if (idx >= 0) existingNames.push(b.name);
        else missingNames.push(b.name);
    }
    return {
        totalCount: builtins.length,
        existingCount: existingNames.length,
        missingCount: missingNames.length,
        existingNames,
        missingNames,
    };
}

/**
 * 将内置基础模块安全合并到现有模块列表（不修改输入数组）
 * @param {Array<Object>} [existingModules=[]]
 * @param {{ overwriteExisting?: boolean }} [options]
 * @returns {{ modules: Array<Object>, addedCount: number, updatedCount: number, skippedCount: number }}
 */
export function mergeBuiltinModules(existingModules = [], { overwriteExisting = false } = {}) {
    const nextModules = JSON.parse(JSON.stringify(Array.isArray(existingModules) ? existingModules : []));
    const builtins = getBuiltinModules();
    let { promptOrder: nextPromptOrder, displayOrder: nextDisplayOrder } = getNextOrdersForNewModule(nextModules);
    let addedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const b of builtins) {
        const idx = findMatchingExistingModuleIndex(nextModules, b);
        if (idx < 0) {
            b.promptOrder = nextPromptOrder++;
            b.displayOrder = nextDisplayOrder++;
            nextModules.push(b);
            addedCount += 1;
        } else if (overwriteExisting) {
            const prev = nextModules[idx] || {};
            nextModules[idx] = {
                ...b,
                id: prev.id || b.id,
                order: typeof prev.order === 'number' ? prev.order : idx,
                promptOrder: typeof prev.promptOrder === 'number' ? prev.promptOrder : b.promptOrder,
                displayOrder: typeof prev.displayOrder === 'number' ? prev.displayOrder : b.displayOrder,
                archived: false,
            };
            updatedCount += 1;
        } else {
            skippedCount += 1;
        }
    }

    nextModules.forEach((m, i) => {
        if (m && typeof m === 'object') m.order = i;
    });

    return {
        modules: nextModules,
        addedCount,
        updatedCount,
        skippedCount,
    };
}
