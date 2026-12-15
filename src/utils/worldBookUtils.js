// 世界书工具模块 - 处理世界书集成功能
import { debugLog, errorLog, infoLog } from "./logger.js";
import {
    eventSource,
    event_types,
    saveSettingsDebounced,
    characters,
    chat_metadata,
    this_chid,
} from '../../../../../../script.js';
import { getContext } from '../../../../../extensions.js';
import { findChar } from '../../../../../utils.js';
import {
    METADATA_KEY,
    world_info,
    world_names,
    selected_world_info,
    createNewWorldInfo,
    createWorldInfoEntry,
    saveWorldInfo,
    loadWorldInfo,
    updateWorldInfoList,
    newWorldInfoEntryTemplate,
    getWorldInfoSettings,
    worldInfoCache,
    onWorldInfoChange,
    reloadEditor,
} from '../../../../../world-info.js';
import { CONTINUITY_CORE_IDENTIFIER } from '../singleton/configManager.js';
import configManager from '../singleton/configManager.js';

// 世界书相关常量定义
export const WORLD_BOOK_CONSTANTS = {
    // 世界书名称常量
    worldBookName: CONTINUITY_CORE_IDENTIFIER,

    // 版本信息常量
    version: '1.0.0',
};

// 世界书条目配置常量
export const WORLD_BOOK_ENTRIES = {
    entries: [
        {
            key: [],
            comment: '必看说明',
            content: '{{//\n可以随意修改插入位置，但不要修改条目名。\n}}',
            constant: true,
            order: 9999,
            position: 4, // 0 = before_char
            disable: false,
            excludeRecursion: true,
            preventRecursion: true,
            probability: 100,
            useProbability: true,
            depth: 0,
        },
        {
            key: [],
            comment: '版本信息',
            content: '{{//\n当前世界书版本：' + WORLD_BOOK_CONSTANTS.version + '\n最后更新时间：' + new Date().toISOString().split('T')[0] + '\n}}',
            constant: true,
            order: 9999,
            position: 4, // 0 = before_char
            disable: false,
            excludeRecursion: true,
            preventRecursion: true,
            probability: 100,
            useProbability: true,
            depth: 0,
        },
        {
            key: [],
            comment: '模块生成规则',
            content: '{{ccore_module_prompt}}',
            legacyContents: ['{{CONTINUITY_PROMPT}}'],
            constant: true,
            order: 1,
            position: 4,
            disable: false,
            excludeRecursion: true,
            preventRecursion: true,
            probability: 100,
            useProbability: true,
            depth: 9999,
        },
        {
            key: [],
            comment: '模块输出顺序',
            content: '{{ccore_module_order}}',
            legacyContents: ['{{CONTINUITY_ORDER}}'],
            constant: true,
            order: 9999,
            position: 4,
            disable: false,
            excludeRecursion: true,
            preventRecursion: true,
            probability: 100,
            useProbability: true,
            depth: 1,
        },
        {
            key: [],
            comment: '模块使用说明',
            content: '{{ccore_module_guide}}',
            legacyContents: ['{{CONTINUITY_USAGE_GUIDE}}'],
            constant: true,
            order: 9998,
            position: 4,
            disable: false,
            excludeRecursion: true,
            preventRecursion: true,
            probability: 100,
            useProbability: true,
            depth: 1,
        },
        {
            key: [],
            comment: '模块数据',
            content: '{{ccore_module_data}}',
            legacyContents: ['{{CONTINUITY_MODULE_DATA}}'],
            constant: true,
            order: 2,
            position: 4,
            disable: false,
            // excludeRecursion=true：本条目是蓝灯，无需被递归再次激活
            excludeRecursion: true,
            // ⚠️ 必须 false：preventRecursion=true 时 ST 不把本条 content（宏展开后的模块数据）
            // 放进递归缓冲（world-info.js:4765），世界书关键词绿灯就永远扫不到异步模块数据。
            preventRecursion: false,
            probability: 100,
            useProbability: true,
            depth: 9999,
        }
    ]
}

/**
 * 逐层条目的 content / legacy content 解析（新旧宏名都认）。
 * 第 N 楼 = ccore_module_data_diff_recent_N（旧名 CONTINUITY_MSG_MODULE_N）。
 */
const PER_FLOOR_CONTENT_RE = /^\{\{(?:CONTINUITY_MSG_MODULE_|ccore_module_data_diff_recent_)(\d+)\}\}$/;

/** 逐层条目的新 content 文本 */
export function perFloorEntryContent(index) {
    return `{{ccore_module_data_diff_recent_${index}}}`;
}

/** 逐层条目的显示名（自然语言，替代原来直接把宏名当条目名） */
export function perFloorEntryComment(index) {
    return `第 ${index} 楼模块变更`;
}


/**
 * 检查并初始化世界书和条目
 */
export async function checkAndInitializeWorldBook() {
    try {
        // debugLog('[WORLD BOOK]开始检查并初始化世界书', world_info); // 世界书设置
        // debugLog('[WORLD BOOK]开始检查并初始化世界书', world_names); // 所有世界书名
        // const testWorldBookData = await loadWorldInfo(world_names[0]);
        // debugLog('[WORLD BOOK]世界书', testWorldBookData);

        if (configManager.isLoaded) {
            registerCallback();
        }
        else {
            configManager.registerLoadCallback(async () => {
                registerCallback();
            });
        }

        // await updateWorldInfoList();
    } catch (error) {
        errorLog('检查并初始化世界书失败:', error);
    }
}

async function registerCallback() {
    const worldBookName = WORLD_BOOK_CONSTANTS.worldBookName;
    const worldBookData = await getWorldBook(worldBookName);

    await createEntry(worldBookName, worldBookData);
    await createConfigEntry(worldBookName, worldBookData);
    await updateWorldInfoList();
}

/**
 * 将世界书添加到全局设置
 */
export function addWorldBookToGlobalSettings(worldBookName, saveNow = false) {
    if (!selected_world_info.includes(worldBookName)) {
        debugLog(`[WORLD BOOK]世界书"${worldBookName}"未添加到selected_world_info，添加`);
        selected_world_info.push(worldBookName);
        Object.assign(world_info, { globalSelect: selected_world_info });
        saveSettingsDebounced();
        if (saveNow) {
            (async () => {
                await updateWorldInfoList();
            })();
        }
    }
    else if (saveNow) {
        checkAndInitializeWorldBook();
    }
}

/**
 * 将世界书从全局设置中移除
 */
export function removeWorldBookFromGlobalSettings(worldBookName, saveNow = false) {
    const index = selected_world_info.indexOf(worldBookName);
    if (index !== -1) {
        debugLog(`[WORLD BOOK]世界书"${worldBookName}"已从selected_world_info中移除`);
        selected_world_info.splice(index, 1);
        Object.assign(world_info, { globalSelect: selected_world_info });
        saveSettingsDebounced();
        if (saveNow) {
            (async () => {
                await updateWorldInfoList();
            })();
        }
    }
}

/**
 * 应用「世界书摘除」开关：开启时把 [CCore] 从全局世界书列表移除，关闭时加回。
 * 只在开关变化/启动时调用；不额外记录状态，判据就是当前全局列表里有没有。
 * @param {boolean} detach 是否摘除
 */
export function applyWorldBookDetach(detach) {
    const worldBookName = WORLD_BOOK_CONSTANTS.worldBookName;
    if (!Array.isArray(selected_world_info)) return;
    const inGlobal = selected_world_info.includes(worldBookName);
    if (detach && inGlobal) {
        removeWorldBookFromGlobalSettings(worldBookName, true);
        infoLog('[WORLD BOOK]已从全局世界书摘除（宏注入方式已接管提示词）');
    } else if (!detach && !inGlobal && configManager.isExtensionEnabled()) {
        addWorldBookToGlobalSettings(worldBookName, true);
        infoLog('[WORLD BOOK]已加回全局世界书');
    }
}

/**
 * 创建世界书和条目
 */
async function getWorldBook(worldBookName) {
    try {
        // 检查世界书是否存在
        if (!world_names || !Array.isArray(world_names)) {
            errorLog('[WORLD BOOK]world_names未定义或不是数组，无法检查世界书');
            return null;
        }

        let worldBookExists = world_names.includes(worldBookName);
        let result = worldBookExists;
        if (!worldBookExists) {
            // 创建新的世界书
            debugLog(`[WORLD BOOK]世界书"${worldBookName}"不存在，开始创建`);
            result = await createNewWorldInfo(worldBookName);
            // if (result === true) {
            //     // 只在第一次创建时将世界书添加到全局设置
            //     addWorldBookToGlobalSettings(worldBookName);
            // }
        }
        // 启动时的世界书加回策略：
        //  - 扩展禁用 → 移出全局列表；
        //  - 自动注入模式 → 保持现状（摘除动作已在用户切换开关时执行过，这里不再主动加/删）；
        //  - 世界书宏模式 → 加回全局列表。
        if (!configManager.isExtensionEnabled()) {
            removeWorldBookFromGlobalSettings(worldBookName);
        }
        else if (configManager.getMacroInjectConfig().injectMode !== 'extension') {
            addWorldBookToGlobalSettings(worldBookName);
        }

        if (result !== true) {
            errorLog(`[WORLD BOOK]创建世界书"${worldBookName}"失败，结果: ${result}`);
            return null;
        }

        return await loadWorldInfo(worldBookName);
    } catch (error) {
        errorLog(`[WORLD BOOK]创建世界书"${worldBookName}"和条目失败:`, error);
        return null;
    }
}

/**
 * 条目的所有可识别 content 文本（新名 + 旧名）。
 * 2026-12 起条目名改为自然语言，判重改为按 content（宏文本）识别：
 * 用户改名不会导致重复创建；老条目的 content 是旧宏名，故 legacyContents 一并比较。
 */
function entryContents(entryConfig) {
    return [entryConfig.content, ...(entryConfig.legacyContents || [])]
        .filter(Boolean)
        .map(text => String(text).trim());
}

/**
 * 按 content 查找已有条目（content 不是稳定值时退回按 comment 查找）。
 * 宏条目的 content 是稳定宏文本 → 用户改条目名也不会重复创建；
 * 「版本信息」这类 content 每次加载都变，必须按 comment 识别。
 * @returns {Object|null}
 */
function findEntryByContent(worldBookData, entryConfig) {
    if (!worldBookData || !worldBookData.entries) return null;
    const entriesArray = Object.keys(worldBookData.entries).map(key => worldBookData.entries[key]);

    const wanted = entryContents(entryConfig);
    if (wanted.length) {
        const byContent = entriesArray.find(entry => entry && wanted.includes(String(entry.content || '').trim()));
        if (byContent) return byContent;
    }

    const wantedComments = [entryConfig.comment, ...(entryConfig.legacyComments || [])]
        .filter(Boolean)
        .map(text => String(text).trim());
    if (wantedComments.length) {
        return entriesArray.find(entry => entry && wantedComments.includes(String(entry.comment || '').trim())) || null;
    }
    return null;
}

/**
 * 老条目就地迁移：
 *  - comment 改成自然语言名（不再把宏名当条目名）；
 *  - content 里的旧宏名换成新宏名（旧名仍注册为别名，功能不变，只是避免两套名字长期混用）。
 * @returns {boolean} 是否发生了修改
 */
function migrateEntryComment(foundEntry, entryConfig) {
    if (!foundEntry) return false;
    let changed = false;

    const nextComment = entryConfig.comment;
    if (nextComment && foundEntry.comment !== nextComment) {
        foundEntry.comment = nextComment;
        changed = true;
    }

    const currentContent = String(foundEntry.content || '').trim();
    const legacyContents = (entryConfig.legacyContents || []).map(text => String(text).trim());
    if (entryConfig.content && legacyContents.includes(currentContent) && foundEntry.content !== entryConfig.content) {
        foundEntry.content = entryConfig.content;
        changed = true;
    }

    return changed;
}

/**
 * 解析逐层条目编号（content 优先，旧数据兜底看 comment）。
 * @returns {number} 编号；非逐层条目返回 NaN
 */
function parsePerFloorNumber(entry) {
    const fromContent = String(entry?.content || '').trim().match(PER_FLOOR_CONTENT_RE);
    if (fromContent) return parseInt(fromContent[1], 10);
    const fromComment = String(entry?.comment || '').trim().match(PER_FLOOR_CONTENT_RE);
    if (fromComment) return parseInt(fromComment[1], 10);
    return NaN;
}

/**
 * 从worldBookData.entries中获取以往创建的最大数字
 * @param {Object} worldBookData 世界书数据
 * @returns {number} 最大数字，如果没有找到则返回0
 */
function getMaxExistingEntryNumber(worldBookData) {
    if (!worldBookData || !worldBookData.entries) {
        return 0;
    }

    // 将entries对象转换为数组
    const entriesArray = Object.keys(worldBookData.entries).map(key => worldBookData.entries[key]);

    let maxNumber = 0;

    entriesArray.forEach(entry => {
        const number = parsePerFloorNumber(entry);
        if (!isNaN(number) && number > maxNumber) {
            maxNumber = number;
        }
    });

    return maxNumber;
}

/**
 * 创建世界书条目
 */
async function createEntry(worldBookName, worldBookData) {
    try {
        const createdEntries = [];

        // 遍历所有定义的条目并创建
        for (const entryConfig of WORLD_BOOK_ENTRIES.entries) {
            // 检查条目是否已存在（按 content 识别，改名不会重复创建）
            const existingEntry = findEntryByContent(worldBookData, entryConfig);
            if (existingEntry) {
                if (migrateEntryComment(existingEntry, entryConfig)) {
                    debugLog(`[WORLD BOOK]老条目已就地迁移（改名/换新宏名）："${entryConfig.comment}"`);
                } else {
                    debugLog(`[WORLD BOOK]默认条目"${entryConfig.comment}"已存在，跳过创建`);
                }
                continue;
            }

            // debugLog('[WORLD BOOK]创建条目的世界书', worldBookData);
            // 创建条目 - 需要传递世界书数据对象作为第二个参数
            const entry = createWorldInfoEntry(worldBookName, worldBookData);

            if (!entry) {
                errorLog(`[WORLD BOOK]创建默认条目失败: ${entryConfig.comment}`, entryConfig);
                continue;
            }

            // 更新条目的属性，确保格式符合世界书系统要求
            Object.assign(entry, {
                key: entryConfig.key, // 键值必须是数组
                keysecondary: [], // 次要键值数组
                comment: entryConfig.comment,
                content: entryConfig.content,
                constant: entryConfig.constant !== undefined ? entryConfig.constant : true, // 蓝灯
                selective: false,
                selectiveLogic: 0,
                addMemo: true,
                order: entryConfig.order !== undefined ? entryConfig.order : 100,
                position: entryConfig.position !== undefined ? entryConfig.position : 0, // 0 = before_char
                disable: entryConfig.disable !== undefined ? entryConfig.disable : false,
                excludeRecursion: entryConfig.excludeRecursion !== undefined ? entryConfig.excludeRecursion : false,
                preventRecursion: entryConfig.preventRecursion !== undefined ? entryConfig.preventRecursion : false,
                probability: entryConfig.probability !== undefined ? entryConfig.probability : 100,
                useProbability: entryConfig.useProbability !== undefined ? entryConfig.useProbability : true,
                depth: entryConfig.depth !== undefined ? entryConfig.depth : 4,
                group: '',
                groupOverride: false,
                groupWeight: 100,
                use_regex: false,
                characterFilter: {
                    isExclude: false,
                    names: [],
                    tags: []
                }
            });

            createdEntries.push(entry);
            debugLog(`[WORLD BOOK]条目"${entryConfig.comment}"创建成功`);
        }

        // 保存世界书
        await saveWorldInfo(worldBookName, worldBookData, true);

        debugLog(`[WORLD BOOK]所有默认条目创建成功，共创建了 ${createdEntries.length} 个条目`);
        return createdEntries;
    } catch (error) {
        errorLog('[WORLD BOOK]创建默认条目失败:', error);
        return null;
    }
}

export async function createConfigEntry(worldBookName, worldBookData) {
    try {
        const createdEntries = [];

        // 获取以往创建的最大数字
        const maxExistingNumber = getMaxExistingEntryNumber(worldBookData);

        const entryCount = configManager.getGlobalSettings().contentRemainLayers || 9;

        for (let i = 0; i < entryCount; i++) {
            // 只在奇数索引时判断条目是否存在
            if (i % 2 === 1) {
                const entryConfig = {
                    comment: perFloorEntryComment(i),
                    content: perFloorEntryContent(i),
                    legacyContents: [`{{CONTINUITY_MSG_MODULE_${i}}}`],
                };
                const existingEntry = findEntryByContent(worldBookData, entryConfig);
                if (existingEntry) {
                    if (migrateEntryComment(existingEntry, entryConfig)) {
                        debugLog(`[WORLD BOOK]逐层老条目已就地迁移（改名/换新宏名）："${entryConfig.comment}"`);
                    } else {
                        debugLog(`[WORLD BOOK]配置条目"${entryConfig.comment}"已存在，跳过创建`);
                    }
                    continue;
                }
                else {
                    const entry = createWorldInfoEntry(worldBookName, worldBookData);
                    Object.assign(entry, {
                        key: [], // 键值必须是数组
                        keysecondary: [], // 次要键值数组
                        comment: entryConfig.comment,
                        content: entryConfig.content,
                        constant: true, // 蓝灯
                        selective: false,
                        selectiveLogic: 0,
                        addMemo: true,
                        order: 0,
                        position: 4, // 0 = before_char
                        role: 2,// assistant
                        disable: false,
                        excludeRecursion: false,
                        preventRecursion: false,
                        probability: 100,
                        useProbability: true,
                        depth: i,
                        group: '',
                        groupOverride: false,
                        groupWeight: 100,
                        use_regex: false,
                        characterFilter: {
                            isExclude: false,
                            names: [],
                            tags: []
                        }
                    });

                    createdEntries.push(entry);
                    debugLog(`[WORLD BOOK]配置条目"${entry.comment}"创建成功`);
                }
            }
        }

        // 处理超出当前entryCount的旧条目，将它们设置为disabled: true
        if (maxExistingNumber > entryCount) {
            debugLog(`[WORLD BOOK]发现超出当前entryCount(${entryCount})的旧条目，最大编号为${maxExistingNumber}`);

            // 将entries对象转换为数组
            const entriesArray = Object.keys(worldBookData.entries).map(key => worldBookData.entries[key]);

            let disabledCount = 0;
            entriesArray.forEach(entry => {
                const number = parsePerFloorNumber(entry);
                if (!isNaN(number) && number >= entryCount) {
                    // 超出当前entryCount的条目，设置为disabled
                    entry.disable = true;
                    disabledCount++;
                    debugLog(`[WORLD BOOK]已禁用条目: ${entry.comment || number}`);
                }
            });

            debugLog(`[WORLD BOOK]共禁用了 ${disabledCount} 个超出范围的条目`);
        }

        // 保存世界书
        await saveWorldInfo(worldBookName, worldBookData, true);

        debugLog(`[WORLD BOOK]所有配置条目创建成功，共创建了 ${createdEntries.length} 个条目`);
        return createdEntries;
    } catch (error) {
        errorLog('[WORLD BOOK]创建配置条目失败:', error);
        return null;
    }
}

export function getTestData() {
    debugLog("[WORLD BOOK]获取world_info", world_info);
    debugLog("[WORLD BOOK]获取Context", getContext());
}

export async function getCurrentCharBooks() {
    // const context = getContext();
    let books = [];
    if (this_chid) {
        const character = characters[this_chid];
        if (character) {
            if (character.data?.extensions?.world) {
                books.push(character.data?.extensions?.world);//角色世界书
            }

            const charLore = world_info?.charLore?.find(book => book.name === character.name);
            if (charLore) {
                books.push(...charLore.extraBooks);//附加世界书
            }

            const chatBook = chat_metadata?.[METADATA_KEY];
            if (chatBook) {
                books.push(chatBook);//聊天世界书
            }
        }
    }
    debugLog("[WORLD BOOK]获取当前角色世界书", books);

    const booksData = await getAllBooksData(books);
    debugLog("[WORLD BOOK]获取当前角色世界书数据", booksData);

    return booksData;
}

async function getAllBooksData(books) {
    let booksData = [];
    for (const book of books) {
        const data = await loadWorldInfo(book); // await 现在有效
        if (data) {
            booksData.push(data);
        }
    }
    return booksData;
}
