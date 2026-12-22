// src/services/pluginBackupCore.js
// 全插件配置导出/导入纯核心逻辑（零 ST 依赖）：
//   - 默认自动剥离 API Key / Token / Secret / 私有端点 / API 连接管理 profiles 等隐私字段
//   - 支持可选携带隐私字段（includeSecrets）
//   - 支持合并导入 / 覆盖导入与保留本机密钥（preserveLocalSecrets）
//   - 外部导入的提示词库后置脚本强制清除信任态（复用 sanitizeImportedPostActions）
//   - 生成逐分区差异预览摘要

import { sanitizeImportedPostActions } from './postActionCore.js';

export const PLUGIN_BACKUP_FORMAT = 'ccore_plugin_backup';
export const PLUGIN_BACKUP_SCHEMA_VERSION = 1;

export const PLUGIN_BACKUP_SECTION_DEFS = Object.freeze([
    // config
    { id: 'extensionConfig', label: '插件全局开关与功能增强', category: 'config' },
    { id: 'moduleConfig', label: '模块与全局规则', category: 'config' },
    { id: 'asyncConfig', label: '全局异步配置', category: 'config' },
    { id: 'generatorConfig', label: '自定义生成任务', category: 'config' },
    { id: 'imageConfig', label: '配图配置', category: 'config' },
    { id: 'voiceConfig', label: '配音配置', category: 'config' },
    { id: 'phoneConfig', label: '小手机配置', category: 'config' },
    { id: 'chatToolsConfig', label: '聊天与阅读工具配置', category: 'config' },
    { id: 'characterBindings', label: '角色卡变量与世界书绑定', category: 'config' },
    // library
    { id: 'promptLibrary', label: '提示词库与画风预设', category: 'library' },
    { id: 'characters', label: '核心角色库', category: 'library' },
    { id: 'imageCharacters', label: '角色外貌库', category: 'library' },
    { id: 'imageOutfits', label: '服装库', category: 'library' },
    { id: 'voiceProfiles', label: '声线库', category: 'library' },
]);

const SECTION_DEF_BY_ID = new Map(PLUGIN_BACKUP_SECTION_DEFS.map(d => [d.id, d]));
const SECRET_KEY_RE = /^(apiKey|api_key|secretId|secret|token|accessToken|password|authorization)$/i;

function deepClone(value) {
    if (value === undefined) return undefined;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return value;
    }
}

function isPlainObject(v) {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function clearStringField(obj, key, path, strippedPaths) {
    if (!isPlainObject(obj)) return 0;
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) {
        obj[key] = '';
        strippedPaths.push(path);
        return 1;
    }
    return 0;
}

function clearArrayField(obj, key, path, strippedPaths) {
    if (!isPlainObject(obj) || !Array.isArray(obj[key]) || obj[key].length === 0) return 0;
    const count = obj[key].length;
    obj[key] = [];
    strippedPaths.push(`${path} (${count})`);
    return count;
}

function stripCustomApiObject(apiObj, basePath, strippedPaths) {
    if (!isPlainObject(apiObj)) return 0;
    let count = 0;
    count += clearStringField(apiObj, 'key', `${basePath}.key`, strippedPaths);
    count += clearStringField(apiObj, 'secretId', `${basePath}.secretId`, strippedPaths);
    count += clearStringField(apiObj, 'apiurl', `${basePath}.apiurl`, strippedPaths);
    return count;
}

function sweepCustomApisAndSecrets(node, path, strippedPaths, visited = new WeakSet()) {
    if (!node || typeof node !== 'object') return 0;
    if (visited.has(node)) return 0;
    visited.add(node);

    let count = 0;
    if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
            count += sweepCustomApisAndSecrets(node[i], `${path}[${i}]`, strippedPaths, visited);
        }
        return count;
    }

    for (const [k, v] of Object.entries(node)) {
        const curPath = path ? `${path}.${k}` : k;
        if (k === 'customApi' && isPlainObject(v)) {
            count += stripCustomApiObject(v, curPath, strippedPaths);
            continue;
        }
        if (SECRET_KEY_RE.test(k) && typeof v === 'string' && v.trim().length > 0) {
            node[k] = '';
            strippedPaths.push(curPath);
            count += 1;
            continue;
        }
        if (v && typeof v === 'object') {
            count += sweepCustomApisAndSecrets(v, curPath, strippedPaths, visited);
        }
    }
    return count;
}

/**
 * 脱敏快照（默认 includeSecrets=false：剥离全部 API 密钥、端点地址、连接管理 profiles 与任意 nested token/secret）
 * 保留非隐私字段（如 max_tokens、referenceId、model、prompt 模板等）。
 * @param {Object} rawSections
 * @param {{ includeSecrets?: boolean }} [options]
 * @returns {{ sections: Object, strippedCount: number, strippedPaths: string[] }}
 */
export function sanitizePluginBackupSnapshot(rawSections = {}, { includeSecrets = false } = {}) {
    const sections = deepClone(isPlainObject(rawSections) ? rawSections : {});
    if (includeSecrets) {
        return { sections, strippedCount: 0, strippedPaths: [] };
    }

    const strippedPaths = [];
    let strippedCount = 0;

    // 1. extensionConfig
    const ext = sections.extensionConfig;
    if (isPlainObject(ext)) {
        if (isPlainObject(ext.stFeatureEnhance?.apiManager)) {
            strippedCount += clearArrayField(
                ext.stFeatureEnhance.apiManager,
                'profiles',
                'extensionConfig.stFeatureEnhance.apiManager.profiles',
                strippedPaths,
            );
            strippedCount += clearStringField(
                ext.stFeatureEnhance.apiManager,
                'selectedProfileId',
                'extensionConfig.stFeatureEnhance.apiManager.selectedProfileId',
                strippedPaths,
            );
        }
        if (isPlainObject(ext.server)) {
            strippedCount += clearStringField(ext.server, 'url', 'extensionConfig.server.url', strippedPaths);
        }
    }

    // 2. imageConfig
    const img = sections.imageConfig;
    if (isPlainObject(img)) {
        if (isPlainObject(img.nai)) {
            strippedCount += clearStringField(img.nai, 'apiKey', 'imageConfig.nai.apiKey', strippedPaths);
            strippedCount += clearStringField(img.nai, 'endpoint', 'imageConfig.nai.endpoint', strippedPaths);
            strippedCount += clearArrayField(img.nai, 'endpointPresets', 'imageConfig.nai.endpointPresets', strippedPaths);
            strippedCount += clearStringField(img.nai, 'activeEndpointPresetId', 'imageConfig.nai.activeEndpointPresetId', strippedPaths);
        }
    }

    // 3. voiceConfig
    const voice = sections.voiceConfig;
    if (isPlainObject(voice)) {
        if (isPlainObject(voice.fish)) {
            strippedCount += clearStringField(voice.fish, 'apiKey', 'voiceConfig.fish.apiKey', strippedPaths);
            strippedCount += clearStringField(voice.fish, 'endpoint', 'voiceConfig.fish.endpoint', strippedPaths);
            strippedCount += clearArrayField(voice.fish, 'endpointPresets', 'voiceConfig.fish.endpointPresets', strippedPaths);
            strippedCount += clearStringField(voice.fish, 'activeEndpointPresetId', 'voiceConfig.fish.activeEndpointPresetId', strippedPaths);
        }
        if (isPlainObject(voice.gptsovits)) {
            strippedCount += clearStringField(voice.gptsovits, 'endpoint', 'voiceConfig.gptsovits.endpoint', strippedPaths);
        }
    }

    // 4. 所有 customApi 与兜底敏感键扫描
    strippedCount += sweepCustomApisAndSecrets(sections, '', strippedPaths);

    return { sections, strippedCount, strippedPaths };
}

/**
 * 构建整插件备份信封 JSON
 * @param {Object} rawSections
 * @param {{ selectedSectionIds?: string[]|null, includeSecrets?: boolean, pluginVersion?: string }} [options]
 */
export function buildPluginBackupEnvelope(rawSections = {}, {
    selectedSectionIds = null,
    includeSecrets = false,
    pluginVersion = '',
} = {}) {
    const src = isPlainObject(rawSections) ? rawSections : {};
    const wanted = Array.isArray(selectedSectionIds)
        ? selectedSectionIds.filter(id => SECTION_DEF_BY_ID.has(id) && src[id] !== undefined)
        : PLUGIN_BACKUP_SECTION_DEFS.map(d => d.id).filter(id => src[id] !== undefined);

    const picked = {};
    for (const id of wanted) {
        picked[id] = src[id];
    }

    const { sections, strippedCount } = sanitizePluginBackupSnapshot(picked, { includeSecrets });
    return {
        format: PLUGIN_BACKUP_FORMAT,
        schemaVersion: PLUGIN_BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        pluginVersion: String(pluginVersion || '').trim(),
        includeSecrets: Boolean(includeSecrets),
        strippedSecretCount: strippedCount,
        sections,
    };
}

/**
 * 校验外部导入的整插件备份 JSON
 * @param {*} parsed
 * @returns {{ valid: boolean, error: string, envelope: Object|null, presentSectionIds: string[] }}
 */
export function validatePluginBackupEnvelope(parsed) {
    if (!isPlainObject(parsed)) {
        return { valid: false, error: '文件内容不是有效的 JSON 对象。', envelope: null, presentSectionIds: [] };
    }
    if (parsed.format !== PLUGIN_BACKUP_FORMAT) {
        return { valid: false, error: `不支持的备份格式（期望 ${PLUGIN_BACKUP_FORMAT}）。`, envelope: null, presentSectionIds: [] };
    }
    if (!isPlainObject(parsed.sections)) {
        return { valid: false, error: '备份文件缺少 sections 字段或格式无效。', envelope: null, presentSectionIds: [] };
    }

    const presentSectionIds = PLUGIN_BACKUP_SECTION_DEFS
        .map(d => d.id)
        .filter(id => Object.prototype.hasOwnProperty.call(parsed.sections, id) && parsed.sections[id] !== undefined);

    if (presentSectionIds.length === 0) {
        return { valid: false, error: '备份文件不包含任何可识别的配置分区。', envelope: null, presentSectionIds: [] };
    }

    return {
        valid: true,
        error: '',
        envelope: parsed,
        presentSectionIds,
    };
}

function restoreCustomApiFields(curApi, nextApi) {
    if (!isPlainObject(curApi) || !isPlainObject(nextApi)) return;
    if (!String(nextApi.key || '').trim() && !String(nextApi.secretId || '').trim()) {
        if (String(curApi.secretId || '').trim()) nextApi.secretId = curApi.secretId;
        else if (String(curApi.key || '').trim()) nextApi.key = curApi.key;
    }
    if (!String(nextApi.apiurl || '').trim() && String(curApi.apiurl || '').trim()) {
        nextApi.apiurl = curApi.apiurl;
    }
}

/**
 * 若导入值中的密钥/端点为空，保留本机当前值（防止导入脱敏备份时清空本地配置）
 * @param {string} sectionId
 * @param {*} currentVal
 * @param {*} nextVal
 */
export function restorePreservedLocalSecrets(sectionId, currentVal, nextVal) {
    if (!isPlainObject(currentVal) || !isPlainObject(nextVal)) return nextVal;

    if (sectionId === 'extensionConfig') {
        const curApiMgr = currentVal.stFeatureEnhance?.apiManager;
        if (isPlainObject(curApiMgr)) {
            nextVal.stFeatureEnhance ||= {};
            nextVal.stFeatureEnhance.apiManager ||= {};
            const nextApiMgr = nextVal.stFeatureEnhance.apiManager;
            if ((!Array.isArray(nextApiMgr.profiles) || nextApiMgr.profiles.length === 0) && Array.isArray(curApiMgr.profiles) && curApiMgr.profiles.length > 0) {
                nextApiMgr.profiles = deepClone(curApiMgr.profiles);
            }
            if (!String(nextApiMgr.selectedProfileId || '').trim() && String(curApiMgr.selectedProfileId || '').trim()) {
                nextApiMgr.selectedProfileId = curApiMgr.selectedProfileId;
            }
        }
        if (isPlainObject(currentVal.server) && String(currentVal.server.url || '').trim()) {
            nextVal.server ||= {};
            if (!String(nextVal.server.url || '').trim()) {
                nextVal.server.url = currentVal.server.url;
            }
        }
        return nextVal;
    }

    if (sectionId === 'imageConfig') {
        const curNai = currentVal.nai;
        if (isPlainObject(curNai)) {
            nextVal.nai ||= {};
            if (!String(nextVal.nai.apiKey || '').trim() && String(curNai.apiKey || '').trim()) {
                nextVal.nai.apiKey = curNai.apiKey;
            }
            if (!String(nextVal.nai.endpoint || '').trim() && String(curNai.endpoint || '').trim()) {
                nextVal.nai.endpoint = curNai.endpoint;
            }
            if ((!Array.isArray(nextVal.nai.endpointPresets) || nextVal.nai.endpointPresets.length === 0) && Array.isArray(curNai.endpointPresets) && curNai.endpointPresets.length > 0) {
                nextVal.nai.endpointPresets = deepClone(curNai.endpointPresets);
            }
            if (!String(nextVal.nai.activeEndpointPresetId || '').trim() && String(curNai.activeEndpointPresetId || '').trim()) {
                nextVal.nai.activeEndpointPresetId = curNai.activeEndpointPresetId;
            }
        }
        if (isPlainObject(currentVal.async?.customApi) && isPlainObject(nextVal.async?.customApi)) {
            restoreCustomApiFields(currentVal.async.customApi, nextVal.async.customApi);
        }
        return nextVal;
    }

    if (sectionId === 'voiceConfig') {
        const curFish = currentVal.fish;
        if (isPlainObject(curFish)) {
            nextVal.fish ||= {};
            if (!String(nextVal.fish.apiKey || '').trim() && String(curFish.apiKey || '').trim()) {
                nextVal.fish.apiKey = curFish.apiKey;
            }
            if (!String(nextVal.fish.endpoint || '').trim() && String(curFish.endpoint || '').trim()) {
                nextVal.fish.endpoint = curFish.endpoint;
            }
            if ((!Array.isArray(nextVal.fish.endpointPresets) || nextVal.fish.endpointPresets.length === 0) && Array.isArray(curFish.endpointPresets) && curFish.endpointPresets.length > 0) {
                nextVal.fish.endpointPresets = deepClone(curFish.endpointPresets);
            }
            if (!String(nextVal.fish.activeEndpointPresetId || '').trim() && String(curFish.activeEndpointPresetId || '').trim()) {
                nextVal.fish.activeEndpointPresetId = curFish.activeEndpointPresetId;
            }
        }
        if (isPlainObject(currentVal.gptsovits) && String(currentVal.gptsovits.endpoint || '').trim()) {
            nextVal.gptsovits ||= {};
            if (!String(nextVal.gptsovits.endpoint || '').trim()) {
                nextVal.gptsovits.endpoint = currentVal.gptsovits.endpoint;
            }
        }
        if (isPlainObject(currentVal.async?.customApi) && isPlainObject(nextVal.async?.customApi)) {
            restoreCustomApiFields(currentVal.async.customApi, nextVal.async.customApi);
        }
        return nextVal;
    }

    if (sectionId === 'asyncConfig') {
        if (isPlainObject(currentVal.customApi) && isPlainObject(nextVal.customApi)) {
            restoreCustomApiFields(currentVal.customApi, nextVal.customApi);
        }
        if (isPlainObject(currentVal.scopes) && isPlainObject(nextVal.scopes)) {
            for (const [k, curScope] of Object.entries(currentVal.scopes)) {
                const nextScope = nextVal.scopes[k];
                if (isPlainObject(curScope?.overrides?.customApi) && isPlainObject(nextScope?.overrides?.customApi)) {
                    restoreCustomApiFields(curScope.overrides.customApi, nextScope.overrides.customApi);
                }
            }
        }
        return nextVal;
    }

    if (sectionId === 'moduleConfig') {
        if (isPlainObject(currentVal.async?.customApi) && isPlainObject(nextVal.async?.customApi)) {
            restoreCustomApiFields(currentVal.async.customApi, nextVal.async.customApi);
        }
        return nextVal;
    }

    if (sectionId === 'generatorConfig') {
        const curList = Array.isArray(currentVal.generators) ? currentVal.generators : [];
        const nextList = Array.isArray(nextVal.generators) ? nextVal.generators : [];
        for (const nextGen of nextList) {
            if (!isPlainObject(nextGen?.customApi)) continue;
            const curGen = curList.find(g => g && ((nextGen.id && g.id === nextGen.id) || (nextGen.name && g.name === nextGen.name)));
            if (isPlainObject(curGen?.customApi)) {
                restoreCustomApiFields(curGen.customApi, nextGen.customApi);
            }
        }
        return nextVal;
    }

    return nextVal;
}

/**
 * 净化导入的提示词库内所有后置动作脚本（清除 trusted / trustedHash，防第三方备份直接执行任意代码）
 */
export function sanitizeImportedPromptLibraryScripts(promptLibDoc) {
    if (!isPlainObject(promptLibDoc)) return promptLibDoc;
    const out = deepClone(promptLibDoc);
    if (Array.isArray(out.groups)) {
        for (const grp of out.groups) {
            if (!isPlainObject(grp)) continue;
            if (Array.isArray(grp.postActions)) {
                grp.postActions = sanitizeImportedPostActions(grp.postActions);
            }
            if (Array.isArray(grp.prompts)) {
                for (const p of grp.prompts) {
                    if (!isPlainObject(p)) continue;
                    if (isPlainObject(p.postAction)) {
                        delete p.postAction.trusted;
                        delete p.postAction.trustedHash;
                    }
                }
            }
        }
    }
    if (Array.isArray(out.postActions)) {
        out.postActions = sanitizeImportedPostActions(out.postActions);
    }
    return out;
}

function deepMergePlain(base, patch) {
    if (!isPlainObject(base) || !isPlainObject(patch)) return deepClone(patch);
    const out = deepClone(base);
    for (const [k, v] of Object.entries(patch)) {
        if (isPlainObject(out[k]) && isPlainObject(v)) {
            out[k] = deepMergePlain(out[k], v);
        } else {
            out[k] = deepClone(v);
        }
    }
    return out;
}

function mergeArrayByKey(baseArr, incomingArr, keyFn) {
    const out = Array.isArray(baseArr) ? deepClone(baseArr) : [];
    const idxByKey = new Map();
    out.forEach((item, i) => {
        const k = keyFn(item);
        if (k) idxByKey.set(k, i);
    });
    for (const raw of (Array.isArray(incomingArr) ? incomingArr : [])) {
        const item = deepClone(raw);
        const k = keyFn(item);
        if (k && idxByKey.has(k)) {
            out[idxByKey.get(k)] = item;
        } else {
            if (k) idxByKey.set(k, out.length);
            out.push(item);
        }
    }
    return out;
}

function mergeBindingsObject(baseBindings, incomingBindings) {
    const base = isPlainObject(baseBindings) ? deepClone(baseBindings) : { cardDefaults: {}, chatOverrides: {} };
    const inc = isPlainObject(incomingBindings) ? incomingBindings : {};
    return {
        cardDefaults: {
            ...(isPlainObject(base.cardDefaults) ? base.cardDefaults : {}),
            ...(isPlainObject(inc.cardDefaults) ? deepClone(inc.cardDefaults) : {}),
        },
        chatOverrides: {
            ...(isPlainObject(base.chatOverrides) ? base.chatOverrides : {}),
            ...(isPlainObject(inc.chatOverrides) ? deepClone(inc.chatOverrides) : {}),
        },
    };
}

function mergePromptLibraryDocs(currentDoc, incomingDoc) {
    const base = isPlainObject(currentDoc) ? deepClone(currentDoc) : { schemaVersion: 1, updatedAt: 0, groups: [] };
    const inc = sanitizeImportedPromptLibraryScripts(incomingDoc);
    const outGroups = Array.isArray(base.groups) ? base.groups : [];
    const incGroups = Array.isArray(inc?.groups) ? inc.groups : [];

    for (const incGrp of incGroups) {
        if (!isPlainObject(incGrp)) continue;
        const matchIdx = outGroups.findIndex(g => g && (
            (incGrp.id && g.id === incGrp.id)
            || (incGrp.name && g.name === incGrp.name && g.type === incGrp.type)
        ));
        if (matchIdx < 0) {
            outGroups.push(incGrp);
            continue;
        }
        const curGrp = outGroups[matchIdx];
        const mergedPrompts = mergeArrayByKey(
            curGrp.prompts,
            incGrp.prompts,
            p => String(p?.id || p?.label || '').trim(),
        );
        const mergedPostActions = (Array.isArray(curGrp.postActions) || Array.isArray(incGrp.postActions))
            ? mergeArrayByKey(curGrp.postActions, incGrp.postActions, a => String(a?.id || a?.name || '').trim())
            : undefined;
        outGroups[matchIdx] = {
            ...curGrp,
            ...incGrp,
            id: curGrp.id || incGrp.id,
            prompts: mergedPrompts,
            ...(mergedPostActions !== undefined ? { postActions: mergedPostActions } : {}),
        };
    }

    return {
        ...base,
        ...inc,
        groups: outGroups,
        updatedAt: Date.now(),
    };
}

/**
 * 合并或覆盖单个配置分区（支持保留本机密钥与脚本信任净化）
 * @param {string} sectionId
 * @param {*} currentVal
 * @param {*} incomingVal
 * @param {{ mode?: 'merge'|'overwrite', preserveLocalSecrets?: boolean }} [options]
 */
export function mergePluginBackupSection(sectionId, currentVal, incomingVal, {
    mode = 'merge',
    preserveLocalSecrets = true,
} = {}) {
    const incomingSafe = sectionId === 'promptLibrary'
        ? sanitizeImportedPromptLibraryScripts(incomingVal)
        : deepClone(incomingVal);

    let nextVal;
    if (mode === 'overwrite' || !isPlainObject(currentVal)) {
        nextVal = incomingSafe;
    } else if (sectionId === 'moduleConfig') {
        nextVal = {
            ...deepMergePlain(currentVal, incomingSafe),
            modules: mergeArrayByKey(
                currentVal.modules,
                incomingSafe.modules,
                m => String(m?.name || m?.id || '').trim(),
            ),
        };
    } else if (sectionId === 'generatorConfig') {
        nextVal = {
            ...deepMergePlain(currentVal, incomingSafe),
            generators: mergeArrayByKey(
                currentVal.generators,
                incomingSafe.generators,
                g => String(g?.name || g?.id || '').trim(),
            ),
        };
    } else if (sectionId === 'promptLibrary') {
        nextVal = mergePromptLibraryDocs(currentVal, incomingVal);
    } else if (sectionId === 'characters') {
        nextVal = {
            ...deepClone(currentVal),
            ...incomingSafe,
            characters: mergeArrayByKey(currentVal.characters, incomingSafe.characters, c => String(c?.id || '').trim()),
            bindings: mergeBindingsObject(currentVal.bindings, incomingSafe.bindings),
        };
    } else if (sectionId === 'imageCharacters') {
        nextVal = {
            ...deepClone(currentVal),
            ...incomingSafe,
            fields: mergeArrayByKey(currentVal.fields, incomingSafe.fields, f => String(f?.id || f?.key || '').trim()),
            characters: mergeArrayByKey(currentVal.characters, incomingSafe.characters, c => String(c?.id || '').trim()),
            bindings: mergeBindingsObject(currentVal.bindings, incomingSafe.bindings),
        };
    } else if (sectionId === 'imageOutfits') {
        nextVal = {
            ...deepClone(currentVal),
            ...incomingSafe,
            outfits: mergeArrayByKey(currentVal.outfits, incomingSafe.outfits, o => String(o?.id || '').trim()),
            bindings: mergeBindingsObject(currentVal.bindings, incomingSafe.bindings),
        };
    } else if (sectionId === 'voiceProfiles') {
        nextVal = {
            ...deepClone(currentVal),
            ...incomingSafe,
            voices: mergeArrayByKey(currentVal.voices, incomingSafe.voices, v => String(v?.id || '').trim()),
            bindings: mergeBindingsObject(currentVal.bindings, incomingSafe.bindings),
        };
    } else {
        nextVal = deepMergePlain(currentVal, incomingSafe);
    }

    if (preserveLocalSecrets) {
        nextVal = restorePreservedLocalSecrets(sectionId, currentVal, nextVal);
    }
    return nextVal;
}

/**
 * 生成单个分区的简短条目数摘要
 */
export function summarizeSectionCount(sectionId, data) {
    if (!data || typeof data !== 'object') return '无数据';
    if (sectionId === 'moduleConfig') {
        const n = Array.isArray(data.modules) ? data.modules.length : 0;
        return `${n} 个模块`;
    }
    if (sectionId === 'generatorConfig') {
        const n = Array.isArray(data.generators) ? data.generators.length : 0;
        return `${n} 个任务`;
    }
    if (sectionId === 'promptLibrary') {
        const groups = Array.isArray(data.groups) ? data.groups : [];
        const prompts = groups.reduce((acc, g) => acc + (Array.isArray(g?.prompts) ? g.prompts.length : 0), 0);
        return `${groups.length} 组 / ${prompts} 条`;
    }
    if (sectionId === 'characters') {
        return `${Array.isArray(data.characters) ? data.characters.length : 0} 个核心角色`;
    }
    if (sectionId === 'imageCharacters') {
        const c = Array.isArray(data.characters) ? data.characters.length : 0;
        const f = Array.isArray(data.fields) ? data.fields.length : 0;
        return `${c} 个角色 / ${f} 字段`;
    }
    if (sectionId === 'imageOutfits') {
        return `${Array.isArray(data.outfits) ? data.outfits.length : 0} 套服装`;
    }
    if (sectionId === 'voiceProfiles') {
        return `${Array.isArray(data.voices) ? data.voices.length : 0} 条声线`;
    }
    if (sectionId === 'characterBindings') {
        return `${Object.keys(data).length} 项绑定`;
    }
    return '配置对象';
}

function diffArrayCounts(curArr, incArr, keyFn) {
    const curMap = new Map();
    for (const item of (Array.isArray(curArr) ? curArr : [])) {
        const k = keyFn(item);
        if (k) curMap.set(k, JSON.stringify(item));
    }
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    const seenInc = new Set();
    for (const item of (Array.isArray(incArr) ? incArr : [])) {
        const k = keyFn(item);
        if (!k) continue;
        seenInc.add(k);
        if (!curMap.has(k)) added += 1;
        else if (curMap.get(k) !== JSON.stringify(item)) updated += 1;
        else unchanged += 1;
    }
    let keptLocal = 0;
    for (const k of curMap.keys()) {
        if (!seenInc.has(k)) keptLocal += 1;
    }
    return { added, updated, unchanged, keptLocal };
}

function formatListDiffDetail(counts, mode) {
    const parts = [];
    if (counts.added > 0) parts.push(`+${counts.added} 新增`);
    if (counts.updated > 0) parts.push(`~${counts.updated} 更新`);
    if (counts.keptLocal > 0) {
        parts.push(mode === 'overwrite' ? `-${counts.keptLocal} 将移除` : `${counts.keptLocal} 保留`);
    }
    return parts.length > 0 ? parts.join(' / ') : '内容一致';
}

/**
 * 计算整插件备份导入前的逐分区差异预览
 */
export function computePluginBackupDiffSummary(
    currentSections = {},
    incomingSections = {},
    selectedSectionIds = null,
    { mode = 'merge', preserveLocalSecrets = true } = {},
) {
    const cur = isPlainObject(currentSections) ? currentSections : {};
    const inc = isPlainObject(incomingSections) ? incomingSections : {};
    const targetIds = Array.isArray(selectedSectionIds)
        ? selectedSectionIds.filter(id => SECTION_DEF_BY_ID.has(id) && inc[id] !== undefined)
        : PLUGIN_BACKUP_SECTION_DEFS.map(d => d.id).filter(id => inc[id] !== undefined);

    const items = [];
    for (const id of targetIds) {
        const def = SECTION_DEF_BY_ID.get(id);
        const curVal = cur[id];
        const incVal = inc[id];
        const currentSummary = curVal !== undefined ? summarizeSectionCount(id, curVal) : '本机为空';
        const incomingSummary = summarizeSectionCount(id, incVal);

        const nextVal = mergePluginBackupSection(id, curVal, incVal, { mode, preserveLocalSecrets });
        const curStr = JSON.stringify(curVal ?? null);
        const nextStr = JSON.stringify(nextVal ?? null);

        let status = 'modified';
        if (curVal === undefined || curVal === null) status = 'added';
        else if (curStr === nextStr) status = 'unchanged';

        let diffDetail = status === 'unchanged' ? '无变更' : (status === 'added' ? '将新增导入' : (mode === 'overwrite' ? '将覆盖更新' : '将合并更新'));
        if (id === 'moduleConfig') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.modules, incVal?.modules, m => String(m?.name || m?.id || '').trim()), mode);
        } else if (id === 'generatorConfig') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.generators, incVal?.generators, g => String(g?.name || g?.id || '').trim()), mode);
        } else if (id === 'promptLibrary') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.groups, incVal?.groups, g => String(g?.id || `${g?.type}:${g?.name}` || '').trim()), mode);
        } else if (id === 'characters') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.characters, incVal?.characters, c => String(c?.id || '').trim()), mode);
        } else if (id === 'imageCharacters') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.characters, incVal?.characters, c => String(c?.id || '').trim()), mode);
        } else if (id === 'imageOutfits') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.outfits, incVal?.outfits, o => String(o?.id || '').trim()), mode);
        } else if (id === 'voiceProfiles') {
            diffDetail = formatListDiffDetail(diffArrayCounts(curVal?.voices, incVal?.voices, v => String(v?.id || '').trim()), mode);
        }

        items.push({
            id,
            label: def.label,
            category: def.category,
            status,
            currentSummary,
            incomingSummary,
            diffDetail,
        });
    }

    return { items };
}
