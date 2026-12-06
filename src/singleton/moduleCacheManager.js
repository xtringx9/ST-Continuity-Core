import configManager from "./configManager.js";
import { chat, chat_metadata, saveSettingsDebounced } from "../../../../../../script.js";
import { getContext, extension_settings } from "../../../../../extensions.js";
import { errorLog, debugLog, infoLog } from "../utils/logger.js";
import { runModulePipeline } from "../core/pipeline/runModulePipeline.js";
import { withProgress } from "../shared/progressOverlay.js";
import { translate } from "../../../../../i18n.js";

// Tier 2：缓存更新防抖状态（模块级单例状态）
const CACHE_DEBOUNCE_MS = 80;
let _cacheUpdateTimer = null;
let _cacheUpdatePendingForce = false;

class ModuleCacheManager {
    constructor() {
        // 使用嵌套Map结构存储缓存数据
        // 第一层：chat_id_hash -> Map
        // 第二层：messageIndex范围 -> 缓存数据
        this.cache = new Map();

        debugLog("[Module Cache]ModuleCacheManager 初始化完成");
    }

    /**
     * 实际执行缓存重建（双范围写）。
     * 优化：末条是用户消息时，0-endIndex 与 0-null 范围相同，只提取一次、写两个键，
     * 省一次全量提取。末条是 AI 消息时两范围不同，仍提取两次。
     */
    _doUpdateModuleCache(isForce) {
        if (!configManager.isLoaded) return;
        if (!chat || chat.length < 1) return;

        const lastMsg = chat[chat.length - 1];
        const isUserMessage = lastMsg.is_user !== undefined ? lastMsg.is_user : lastMsg.role === 'user';
        const endIndex = chat.length - 1 - (isUserMessage ? 0 : 1);
        const lastIdx = chat.length - 1;

        // 第一次提取（0-endIndex），runModulePipeline 内部会写 0-endIndex 缓存键
        const result = runModulePipeline({
            range: { start: 0, end: endIndex },
            modules: null,
            processType: 'auto',
            force: isForce,
            cache: isForce ? 'write' : 'both',
            buildString: false, // 只写缓存，不读 contentString
        });

        if (endIndex !== lastIdx) {
            // 末条是 AI 消息：0-null 范围不同，需独立提取
            runModulePipeline({
                range: { start: 0, end: null },
                modules: null,
                processType: 'auto',
                force: isForce,
                cache: isForce ? 'write' : 'both',
                buildString: false,
            });
        } else {
            // 末条是用户消息：0-endIndex === 0-null，复用第一次结果写 0-null 键
            moduleCacheManager.setCurrentChatData(0, null, result);
        }

        debugLog("[Module Cache]updateModuleCache 执行完成, isForce:", isForce);
    }

    /**
     * 立即刷新缓存（同步）。
     * 用于必须在同步读（宏 PROMPT_READY）前保证缓存新鲜的场景：CHAT_CHANGED / MESSAGE_SENT。
     * 会合并并消费已排队的 debounce 请求（force 取并集）。
     */
    updateModuleCacheImmediate(isForce) {
        if (_cacheUpdateTimer !== null) {
            if (isForce) _cacheUpdatePendingForce = true;
            isForce = _cacheUpdatePendingForce;
            _cacheUpdatePendingForce = false;
            clearTimeout(_cacheUpdateTimer);
            _cacheUpdateTimer = null;
        }
        moduleCacheManager._doUpdateModuleCache(isForce);
    }

    /**
     * 防抖刷新缓存（80ms 合并 + force 取并集）。
     * 用于 burst 事件（RECEIVED+RENDERED、EDITED+UPDATED 等），无同步读约束。
     */
    updateModuleCacheDebounced(isForce) {
        if (!configManager.isLoaded) return;
        if (!chat || chat.length < 1) return;
        if (isForce) _cacheUpdatePendingForce = true;
        if (_cacheUpdateTimer !== null) return;
        _cacheUpdateTimer = setTimeout(() => {
            const force = _cacheUpdatePendingForce;
            _cacheUpdatePendingForce = false;
            _cacheUpdateTimer = null;
            withProgress(() => moduleCacheManager._doUpdateModuleCache(force), translate('ccore_progress_step_warm_cache'))
                .catch((err) => errorLog('[Module Cache]缓存刷新失败:', err));
        }, CACHE_DEBOUNCE_MS);
    }

    /** @deprecated 用 updateModuleCacheDebounced/Immediate */
    updateModuleCache(isForce) {
        moduleCacheManager.updateModuleCacheDebounced(isForce);
    }

    /** @deprecated */
    updateModuleCacheNoForce() {
        moduleCacheManager.updateModuleCacheDebounced(false);
    }

    /** @deprecated */
    updateModuleCacheForce() {
        moduleCacheManager.updateModuleCacheDebounced(true);
    }

    /**
     * 生成messageIndex范围的键名
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {string} 范围键名
     */
    generateRangeKey(startIndex, endIndex) {
        return `${startIndex}-${endIndex}`;
    }

    /**
     * 获取当前聊天的chat_id_hash
     * @returns {string|number} 当前聊天的chat_id_hash
     */
    getCurrentChatIdHash() {
        return getContext().chatId + '_' + chat_metadata?.chat_id_hash || '';
    }

    /**
     * 检查数据是否已存在
     * @param {string} chatIdHash 聊天ID哈希
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {boolean} 是否存在
     */
    hasData(chatIdHash, startIndex, endIndex) {
        if (!this.cache.has(chatIdHash)) {
            return false;
        }

        const chatCache = this.cache.get(chatIdHash);
        const rangeKey = this.generateRangeKey(startIndex, endIndex);

        return chatCache.has(rangeKey);
    }

    /**
     * 检查当前聊天数据是否已存在（便捷方法）
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {boolean} 是否存在
     */
    hasCurrentChatData(startIndex, endIndex) {
        const chatIdHash = this.getCurrentChatIdHash();
        return this.hasData(chatIdHash, startIndex, endIndex);
    }

    /**
     * 获取缓存数据
     * @param {string} chatIdHash 聊天ID哈希
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {*} 缓存数据，如果不存在则返回undefined
     */
    getData(chatIdHash, startIndex, endIndex) {
        if (!this.hasData(chatIdHash, startIndex, endIndex)) {
            return undefined;
        }

        const chatCache = this.cache.get(chatIdHash);
        const rangeKey = this.generateRangeKey(startIndex, endIndex);

        return chatCache.get(rangeKey);
    }

    /**
     * 获取当前聊天缓存数据（便捷方法）
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {*} 缓存数据，如果不存在则返回undefined
     */
    getCurrentChatData(startIndex, endIndex) {
        const chatIdHash = this.getCurrentChatIdHash();
        return this.getData(chatIdHash, startIndex, endIndex);
    }

    /**
     * 设置缓存数据
     * @param {string} chatIdHash 聊天ID哈希
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @param {*} data 要缓存的数据
     */
    setData(chatIdHash, startIndex, endIndex, data) {
        let haveData = this.hasData(chatIdHash, startIndex, endIndex);
        if (!this.cache.has(chatIdHash)) {
            this.cache.set(chatIdHash, new Map());
        }

        const chatCache = this.cache.get(chatIdHash);
        const rangeKey = this.generateRangeKey(startIndex, endIndex);

        // 清理同 startIndex 下过期的数字 rangeKey(单聊天内累积主因)
        // endIndex 为 null 的是全量缓存,set 会自动覆盖旧值,无需额外清理
        // 保留 updateModuleCache 两次写入的 0-N 和 0-null 各一份
        if (endIndex !== null && endIndex !== undefined) {
            const prefix = `${startIndex}-`;
            for (const existingKey of Array.from(chatCache.keys())) {
                if (existingKey.startsWith(prefix) && existingKey !== rangeKey && !existingKey.endsWith('-null')) {
                    chatCache.delete(existingKey);
                }
            }
        }

        chatCache.set(rangeKey, data);
        debugLog(`[Module Cache]${haveData ? '更新缓存' : '存入缓存'},缓存数据已设置：chatIdHash=${chatIdHash}, range=${rangeKey}`, data);
    }

    /**
     * 设置当前聊天缓存数据（便捷方法）
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @param {*} data 要缓存的数据
     */
    setCurrentChatData(startIndex, endIndex, data) {
        const chatIdHash = this.getCurrentChatIdHash();
        this.setData(chatIdHash, startIndex, endIndex, data);
    }

    /**
     * 删除缓存数据
     * @param {string} chatIdHash 聊天ID哈希
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {boolean} 是否成功删除
     */
    deleteData(chatIdHash, startIndex, endIndex) {
        if (!this.hasData(chatIdHash, startIndex, endIndex)) {
            return false;
        }

        const chatCache = this.cache.get(chatIdHash);
        const rangeKey = this.generateRangeKey(startIndex, endIndex);

        const result = chatCache.delete(rangeKey);

        // 如果chatCache为空，删除整个chatIdHash的缓存
        if (chatCache.size === 0) {
            this.cache.delete(chatIdHash);
        }

        debugLog(`[Module Cache]缓存数据已删除：chatIdHash=${chatIdHash}, range=${rangeKey}`);
        return result;
    }

    /**
     * 删除当前聊天缓存数据（便捷方法）
     * @param {number} startIndex 起始索引
     * @param {number} endIndex 结束索引
     * @returns {boolean} 是否成功删除
     */
    deleteCurrentChatData(startIndex, endIndex) {
        const chatIdHash = this.getCurrentChatIdHash();
        return this.deleteData(chatIdHash, startIndex, endIndex);
    }

    /**
     * 清除指定聊天ID的所有缓存
     * @param {string} chatIdHash 聊天ID哈希
     */
    clearChatCache(chatIdHash) {
        if (this.cache.has(chatIdHash)) {
            this.cache.delete(chatIdHash);
            debugLog(`[Module Cache]已清除聊天缓存：chatIdHash=${chatIdHash}`);
        }
    }

    /**
     * 清除所有缓存
     */
    clearAllCache() {
        this.cache.clear();
        debugLog("[Module Cache]已清除所有缓存数据");
    }

    /**
     * 获取缓存统计信息
     * 统计缓存内各类字符串字符量与结构数量，并按“字符×2 + 对象/数组粗开销”估算占用。
     * 覆盖：raw / customStyles / containerStyles / timeline 版本样式 /
     * timeline raw / timeline variables / nestedInfo 名称 / 索引历史项；
     * 另给出 raw 与变量值的“去重后”字符量，用于区分真实占用与共享引用。
     * @returns {Object} 缓存统计信息
     */
    getCacheStats() {
        const chatStats = {};
        const grand = {
            totalChats: 0,
            totalKeys: 0,
            modules: 0,
            entries: 0,
            rawChars: 0,
            customStylesChars: 0,
            containerStylesChars: 0,
            wrapperOtherChars: 0,
            entryVariablesChars: 0,
            timelineVersions: 0,
            timelineStylesChars: 0,
            timelineRawChars: 0,
            timelineVariablesChars: 0,
            timelineLastVariablesChars: 0,
            nestedEntries: 0,
            nestedVarEntries: 0,
            nestedNameChars: 0,
            historyIndexItems: 0,
            // 去重后的“真实”字符串量（共享引用只算一次）
            uniqueRawChars: 0,
            sharedRawChars: 0,
            uniqueVarValueChars: 0,
            estimatedBytes: 0,
        };

        // 嵌套信息里的字符串：父模块名 + 子模块名 + 嵌套变量名
        const nestedChars = (info) => {
            if (!info) return 0;
            let n = info.parentModule ? info.parentModule.length : 0;
            if (Array.isArray(info.childrenModules)) {
                for (const c of info.childrenModules) n += c ? c.length : 0;
            }
            if (Array.isArray(info.nestedVariables)) {
                for (const v of info.nestedVariables) n += v ? v.length : 0;
            }
            return n;
        };

        // 扁平对象的键值字符量（variables / lastVariables / changedKeys）
        const flatChars = (obj) => {
            if (obj == null) return 0;
            if (Array.isArray(obj)) {
                let n = 0;
                for (const v of obj) n += v == null ? 0 : String(v).length;
                return n;
            }
            if (typeof obj !== 'object') return String(obj).length;
            let n = 0;
            for (const k of Object.keys(obj)) {
                const v = obj[k];
                n += k.length + (v == null ? 0 : String(v).length);
            }
            return n;
        };

        for (const [chatIdHash, rangeMap] of this.cache) {
            const stat = {
                keys: rangeMap.size,
                modules: 0,
                entries: 0,
                rawChars: 0,
                customStylesChars: 0,
                containerStylesChars: 0,
                wrapperOtherChars: 0,
                entryVariablesChars: 0,
                timelineVersions: 0,
                timelineStylesChars: 0,
                timelineRawChars: 0,
                timelineVariablesChars: 0,
                timelineLastVariablesChars: 0,
                nestedEntries: 0,
                nestedVarEntries: 0,
                nestedNameChars: 0,
                historyIndexItems: 0,
                uniqueRawChars: 0,
                sharedRawChars: 0,
                uniqueVarValueChars: 0,
                estimatedBytes: 0,
            };

            // 每个聊天独立去重：raw 字符串按引用，变量值按内容
            const seenRaw = new Set();
            const seenVarValues = new Set();
            const trackRaw = (s) => {
                if (!s || seenRaw.has(s)) return;
                seenRaw.add(s);
                stat.uniqueRawChars += s.length;
            };
            const trackVarValues = (vars) => {
                if (!vars || typeof vars !== 'object') return;
                for (const k of Object.keys(vars)) {
                    const v = vars[k];
                    if (v == null) continue;
                    const s = String(v);
                    if (!seenVarValues.has(s)) {
                        seenVarValues.add(s);
                        stat.uniqueVarValueChars += s.length;
                    }
                }
            };

            for (const [, data] of rangeMap) {
                const content = data && data.content;
                if (!content || typeof content !== 'object') continue;
                for (const moduleName of Object.keys(content)) {
                    const wrapper = content[moduleName];
                    if (!wrapper) continue;
                    stat.modules++;
                    stat.containerStylesChars += wrapper.containerStyles ? wrapper.containerStyles.length : 0;
                    // 包装层其余字符串字段（模块名等），与 containerStyles 分开统计避免漏项
                    for (const k of Object.keys(wrapper)) {
                        if (k === 'data' || k === 'containerStyles') continue;
                        const v = wrapper[k];
                        if (typeof v === 'string') stat.wrapperOtherChars += v.length;
                    }

                    const list = Array.isArray(wrapper.data) ? wrapper.data : [];
                    stat.entries += list.length;
                    for (const entry of list) {
                        if (!entry) continue;
                        stat.customStylesChars += entry.customStyles ? entry.customStyles.length : 0;

                        const md = entry.moduleData;
                        if (!md) continue;

                        const raw = md.raw || '';
                        stat.rawChars += raw.length;
                        trackRaw(raw);
                        stat.entryVariablesChars += flatChars(md.variables);
                        trackVarValues(md.variables);
                        if (Array.isArray(md.messageIndexHistory)) {
                            stat.historyIndexItems += md.messageIndexHistory.length;
                        }

                        const info = md.nestedInfo;
                        if (info) {
                            if (info.isNested) stat.nestedEntries++;
                            if (Array.isArray(info.nestedVariables) && info.nestedVariables.length > 0) {
                                stat.nestedVarEntries++;
                            }
                            stat.nestedNameChars += nestedChars(info);
                        }

                        const timeline = md.timeline;
                        if (Array.isArray(timeline)) {
                            stat.timelineVersions += timeline.length;
                            for (const version of timeline) {
                                if (!version) continue;
                                stat.timelineStylesChars += version.customStyles ? version.customStyles.length : 0;
                                stat.timelineRawChars += version.raw ? version.raw.length : 0;
                                if (version.raw) {
                                    trackRaw(version.raw);
                                    if (version.raw === md.raw) {
                                        stat.sharedRawChars += version.raw.length;
                                    }
                                }
                                stat.timelineVariablesChars += flatChars(version.variables);
                                trackVarValues(version.variables);
                                stat.timelineLastVariablesChars += flatChars(version.lastVariables)
                                    + flatChars(version.changedKeys);
                                if (Array.isArray(version.messageIndexHistory)) {
                                    stat.historyIndexItems += version.messageIndexHistory.length;
                                }
                            }
                        }
                    }
                }
            }

            // 估算：字符按 UTF-16 双字节；条目/版本/模块按粗粒度对象开销；索引历史项按数字槽位
            const totalChars = stat.rawChars + stat.customStylesChars
                + stat.containerStylesChars + stat.wrapperOtherChars + stat.entryVariablesChars
                + stat.timelineStylesChars + stat.timelineRawChars
                + stat.timelineVariablesChars + stat.timelineLastVariablesChars
                + stat.nestedNameChars;
            stat.estimatedBytes = totalChars * 2
                + (stat.entries + stat.timelineVersions) * 160
                + stat.modules * 120
                + stat.historyIndexItems * 8;

            chatStats[chatIdHash] = stat;
            grand.totalChats++;
            grand.totalKeys += stat.keys;
            grand.modules += stat.modules;
            grand.entries += stat.entries;
            grand.rawChars += stat.rawChars;
            grand.customStylesChars += stat.customStylesChars;
            grand.containerStylesChars += stat.containerStylesChars;
            grand.wrapperOtherChars += stat.wrapperOtherChars;
            grand.entryVariablesChars += stat.entryVariablesChars;
            grand.uniqueRawChars += stat.uniqueRawChars;
            grand.sharedRawChars += stat.sharedRawChars;
            grand.uniqueVarValueChars += stat.uniqueVarValueChars;
            grand.timelineVersions += stat.timelineVersions;
            grand.timelineStylesChars += stat.timelineStylesChars;
            grand.timelineRawChars += stat.timelineRawChars;
            grand.timelineVariablesChars += stat.timelineVariablesChars;
            grand.timelineLastVariablesChars += stat.timelineLastVariablesChars;
            grand.nestedEntries += stat.nestedEntries;
            grand.nestedVarEntries += stat.nestedVarEntries;
            grand.nestedNameChars += stat.nestedNameChars;
            grand.historyIndexItems += stat.historyIndexItems;
            grand.estimatedBytes += stat.estimatedBytes;
        }

        return { ...grand, chatStats };
    }


    /**
     * 清除当前聊天的所有缓存
     */
    clearCurrentChatCache() {
        const chatIdHash = this.getCurrentChatIdHash();
        this.clearChatCache(chatIdHash);
    }

    /**
     * 打印当前缓存的原始 Map（原有行为，控制台会持有对象引用，排查内存时请用 outputCacheStats）
     */
    outputCache() {
        infoLog("[Module Cache]打印当前缓存数据:", this.cache);
    }

    /**
     * 打印缓存统计（不输出原始 Map，不会阻止 GC）
     */
    outputCacheStats() {
        const stats = this.getCacheStats();
        const kb = (n) => +(n / 1024).toFixed(1);
        const mb = (n) => +(n / 1024 / 1024).toFixed(2);
        infoLog('[Module Cache] 缓存统计:', {
            聊天数: stats.totalChats,
            范围键数: stats.totalKeys,
            模块数: stats.modules,
            模块条目: stats.entries,
            时间线版本: stats.timelineVersions,
            嵌套条目: stats.nestedEntries,
            含嵌套变量条目: stats.nestedVarEntries,
            索引历史项: stats.historyIndexItems,
            raw_KB: kb(stats.rawChars),
            customStyles_KB: kb(stats.customStylesChars),
            containerStyles_KB: kb(stats.containerStylesChars),
            wrapperOther_KB: kb(stats.wrapperOtherChars),
            entryVariables_KB: kb(stats.entryVariablesChars),
            timelineStyles_KB: kb(stats.timelineStylesChars),
            timelineRaw_KB: kb(stats.timelineRawChars),
            timelineVariables_KB: kb(stats.timelineVariablesChars),
            timelineLastVariables_KB: kb(stats.timelineLastVariablesChars),
            nestedNames_KB: kb(stats.nestedNameChars),
            唯一raw_KB: kb(stats.uniqueRawChars),
            raw共享引用_KB: kb(stats.sharedRawChars),
            唯一变量值_KB: kb(stats.uniqueVarValueChars),
            估算总占用_MB: mb(stats.estimatedBytes),
        });
        infoLog('[Module Cache] 每个聊天明细（字符量与估算）:', stats.chatStats);
    }
}

// 创建单例实例
const moduleCacheManager = new ModuleCacheManager();
export default moduleCacheManager;
