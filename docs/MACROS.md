# 宏清单（ccore_*）

> 本文件是 ST-Continuity-Core 自有宏的**唯一权威清单**。新增/改名/废弃宏时必须同步更新这里。
> 代码位置：`src/core/macro/`（registry / namespace / resolvers / references）+ `src/utils/variableReplacer.js`（预展开）。

## 0. 两层命名 + 一层生成期宏

| 层 | 长什么样 | 谁注册/展开 | 典型用在哪 |
|---|---|---|---|
| **扁平兼容层** | `{{ccore_module_data}}`、`{{ccore_module_data_diff_recent_1}}` | `registry.js` 注册（双引擎） | 世界书条目、提示词预设 |
| **命名空间层** | `{{ccore_module::data::recent::3}}`、`{{ccore_generator::current::refs}}`、`{{ccore_image::charlib}}` | 新引擎：`namespace.js` 注册；老引擎：`variableReplacer` 预展开 | 生成内容提示词、配图提示词、世界书/预设 |
| **生成期宏** | `{{ccore_msg_module}}`、`{{ccore_gen_refs}}` | 不注册，只在预展开里处理 | 生成内容提示词、追加指令 |

命名空间层是**带参**写法，老宏引擎只认 `{{名字}}` 精确匹配，所以带参形式必须在我们的预展开里处理。

---

## 1. 扁平兼容层

| 新名（推荐） | 旧名（别名，仍可用） | 内容 |
|---|---|---|
| `ccore_module_prompt` | `CONTINUITY_PROMPT` | 模块生成规则 |
| `ccore_module_order` | `CONTINUITY_ORDER` | 模块输出顺序 |
| `ccore_module_guide` | `CONTINUITY_USAGE_GUIDE` | 模块使用说明 |
| `ccore_module_data` | `CONTINUITY_MODULE_DATA` | 模块数据汇总 |
| `ccore_module_data_diff_recent_{1,3,5…}` | `CONTINUITY_MSG_MODULE_{1,3,5…}` | 倒数第 N 个回合的模块变更 |

补充：

- 逐层宏的编号范围 = `contentRemainLayers` 以内的**奇数**（模块数据只出现在奇偶交替的楼层族）。`contentRemainLayers=6` → 注册 `_1`、`_3`、`_5`。
- 编号在**扩展启动时**按当时的 `contentRemainLayers` 决定，改配置需刷新页面。
- 两套名字**完全等价**（同一 handler），迁移期可混用；世界书条目创建/迁移时会自动把 content 换成新名。

---

## 2. 命名空间层：`ccore_module::`

```
{{ccore_module::<aspect>[::<锚点>]}}
```

| 写法 | 含义 |
|---|---|
| `ccore_module::prompt` | 同 `{{ccore_module_prompt}}` |
| `ccore_module::order` | 同 `{{ccore_module_order}}` |
| `ccore_module::guide` | 同 `{{ccore_module_guide}}` |
| `ccore_module::data` | 同 `{{ccore_module_data}}`（取当前上下文） |
| `ccore_module::data::latest` | 当前聊天末层 |
| `ccore_module::data::current` | 生成期＝本次生成的目标楼层；非生成期＝末层 |
| `ccore_module::data::default` | 生成期＝目标楼层**前一层**；非生成期＝同无参 |
| `ccore_module::data::<绝对楼层>` | 该楼层为止的累积模块数据 |
| `ccore_module::data::recent::<N>` | 倒数第 N 个回合的累积模块数据（N 从 1 起） |
| `ccore_module::data::diff::<绝对楼层>` | 该楼层发生了哪些模块变更 |
| `ccore_module::data::diff::current` | **`{{ccore_msg_module}}` 的等价写法**：生成期＝本次目标楼层；非生成期＝聊天末层 |
| `ccore_module::data::diff::latest` | 聊天末层的模块变更 |
| `ccore_module::data::diff::recent::<N>` | 倒数第 N 个回合的模块变更 |
| `ccore_module::data::pos::<位置,...>` | 只取指定 `outputPosition` 的模块（可与上面的锚点组合，如 `::latest::pos::body`） |
| `ccore_module::data::only::<模块名,...>` | 只取指定模块的数据（可用于任何锚点，含 `diff::`；`pos::` 与 `only::` 同时给时取交集） |

> `diff::current` / `diff::latest` 固定按 `async-alone` 口径取数（与 `{{ccore_msg_module}}` 一致）。
> 原因：`expandPrompts` 在生成上下文置 `async-alone` **之前**就展开，若走 `getPromptMode()` 会拿到 `async-body` → 该函数按设计返回空串。
> `diff::<数字楼层>` 仍按 `getPromptMode()`，不受此特例影响。

**`only::` 按模块名**（只对 `data` 生效）：

- 命中按模块名（大小写不敏感），并把该模块的 `compatibleModuleNames` 一起带上，别名写法也能取到。
- 指名即取：不再套 `outputPosition` / `includeInModuleData` / `outputMode` / `retainLayers` 这些条件。
- 过滤源是**有效启用集**：被禁用、或角色/聊天绑定关掉的模块取不到（结果自然为空，不做强制启用）。
- `timeReferenceStandard` 模块仍会被管线自动并入（可能出现在结果里）。
- 与 `pos::` 同时给 → 交集，且以 `only::` 为准（不套数据语义条件）。
- `diff::` 分支同样支持：给了 `only::`/`pos::` 时，用该筛选**替换**默认的「正文过滤 + 三态过滤」候选集。

**`pos::` 位置过滤**（只对 `data` 生效）：

- 合法值：`body` / `body_start` / `body_dynamic` / `body_end` / `body_surround` / `after_body` / `embedded` / `specific_position` / `custom`，逗号分隔多值。
- 语义：用「位置」**替换**默认的 `outputPosition==='after_body' || includeInModuleData` 条件；其余数据语义条件保留（全量模块仍要求 `retainLayers!==0`，增量模块照常纳入）。
- 可与 `diff::` 组合（给 `diff` 时替换默认候选集，见上）。
- 实现：`getExplicitFilteredModuleConfigs()`（[promptGenerator.js](promptGenerator.js)），最终仍走 `runModulePipeline({ modules })`，因此 `timeReferenceStandard` 模块会自动并入、`compatibleModuleNames` 别名一并匹配。

非法写法、坐标越界 → 返回空串（不会把宏原文喂给模型）。

---

## 3. 命名空间层：`ccore_generator::`

```
{{ccore_generator::<名称|current>[::content|refs][::<楼层>][::swipe::<外层swipeId>][::version::<内层版本id>]}}
```

| 段 | 缺省 | 说明 |
|---|---|---|
| 名称 | 必填 | generator 的 `name`（英文标识）；写 `current` = **本次正在生成的 generator** |
| aspect | `content` | `content` 取正文；`refs` 取引用 |
| 楼层 | 本次生成的目标楼层 | 绝对楼层号，**只能出现一次**（第二个裸数字判非法） |
| `swipe::N` | 该楼层当前外层 swipe | 正文分支 |
| `version::N` | 该坐标的激活版本 | **界面上的「第 N 版」，从 1 起**（推荐，符合直觉） |
| `index::N` | — | **内部版本 id，从 0 起**（存储层原始 id，可跳号；要精确指定时用） |

版本优先级：`index::` > `version::` > 续写/番外来源版本 > 激活版本。`version::` 越界返回空串（不会回落到激活版本）。

> ℹ️ 内部 id 从 0 起：`appendGeneratorContent` 的新版本 id = `max(existingIds) + 1`，**首个版本是 0**。
> 所以界面「第 2 版」= `version::2` = `index::1`。日常用 `version::` 就够，`index::` 只在需要精确指到某个历史 id 时用。

取数规则：

- **严格本层**：该楼层没有内容就返回空，不做任何跨楼层回退（回退会让「引用」指向错楼层）。
- `current` 只在生成期有意义：模块生成时没有"当前 generator"，解析为空串。
- `::refs` 有两种来源，**优先本次选择**：
  1. 当前生成器 + 弹窗本次选了引用 → 与 `{{ccore_gen_refs}}` 同源，按选择逐条取，并套该提示词条目的 `refsPrefix`/`refsSuffix`；
  2. 其他情况 → 读该楼层该版本 meta 里记录过的引用（历史「指向」）。

示例：

```
{{ccore_generator::extra::content}}                 本层 extra 正文（激活版本）
{{ccore_generator::extra::content::7}}              第 7 楼 extra 正文（激活版本）
{{ccore_generator::current::refs}}                  本次生成选中的引用（多条）
{{ccore_generator::extra::content::7::version::2}}  第 7 楼 extra 的「第 2 版」（推荐）
{{ccore_generator::extra::content::7::index::1}}    同上，用内部 id（界面第 2 版 = id 1）
{{ccore_generator::extra::content::7::swipe::1::version::1}}
```

---

## 3.1 命名空间层：`ccore_image::`

统一提供文生图配置、角色/服装库目录、当前或指定楼层配图方案、单槽方案与 Schema；新宏引擎下以 `list: true` 注册，老宏引擎下由 `variableReplacer.expandPrompts` 预展开（同时保留原有扁平别名兼容）。

| 新命名空间写法（推荐） | 兼容旧名 | 含义 |
|---|---|---|
| `{{ccore_image::size}}` | `{{ccore_image_default_size}}` | 当前默认出图画幅（如 `832x1216`） |
| `{{ccore_image::charlib}}` | `{{ccore_image_charlib}}` | 当前激活的角色库 `[charlib]` + 共享服装库 `[outfitlib]` 合并目录 |
| `{{ccore_image::chars}}` | — | 仅当前激活的角色库 `[charlib]` 目录 |
| `{{ccore_image::outfits}}` | — | 仅当前激活的共享服装库 `[outfitlib]` 目录 |
| `{{ccore_image::plan}}` / `::plan::current` | `{{ccore_image_current_plan}}` | 当前目标楼层（或当前番外）的激活配图方案 `<ccore_image>` 文本 |
| `{{ccore_image::plan::latest}}` | — | 当前聊天末层的激活配图方案 |
| `{{ccore_image::plan::<楼层>}}` | — | 指定楼层的激活配图方案 |
| `{{ccore_image::plan::<楼层>::version::<N>}}` | — | 指定楼层的第 N 版配图方案（`version` 从 1 起，与 `ccore_generator::` 对齐） |
| `{{ccore_image::slot}}` | `{{ccore_image_current_slot}}` | 槽位编辑期当前槽位的 `<ccore_image>` 文本 |
| `{{ccore_image::slot::<slotId>}}` | — | 当前目标楼层（或末层）指定 `slotId` 的单槽 `<ccore_image>` 文本（如 `s2`） |
| `{{ccore_image::slot::<slotId>::<楼层>}}` | — | 指定楼层指定 `slotId` 的单槽 `<ccore_image>` 文本 |
| `{{ccore_image::edit_request}}` | `{{ccore_image_edit_request}}` | 槽位 AI 修改弹窗中的用户修改要求 |
| `{{ccore_image::slot_context}}` | `{{ccore_image_slot_context}}` | 槽位 AI 修改弹窗附带的正文参考 |
| `{{ccore_image::char_schema}}` | `{{ccore_char_schema}}` | 角色库字段 Schema（动态包含自定义字段） |
| `{{ccore_image::char_current}}` | `{{ccore_char_current}}` | 角色库 AI 建卡/改字段弹窗中的当前角色状态上下文 |
| `{{ccore_image::char_request}}` | `{{ccore_char_request}}` | 角色库 AI 建卡/改字段弹窗中的用户需求/参考资料 |
| `{{ccore_image::outfit_schema}}` | `{{ccore_outfit_schema}}` | 服装库 8 字段 Schema（含 `canon`） |
| `{{ccore_image::outfit_current}}` | `{{ccore_outfit_current}}` | 服装库 AI 建卡/改字段弹窗中的当前服装状态上下文 |
| `{{ccore_image::outfit_request}}` | `{{ccore_outfit_request}}` | 服装库 AI 建卡/改字段弹窗中的用户需求/参考资料 |

> 默认的配图规划、补充配图、槽位修改、角色库默认提示词、服装库默认提示词模板均已优先采用 `{{ccore_image::...}}`；通过本插件生成器发送请求时，无论用户是否启用 ST 新宏引擎，都会在发出前预展开。

---

## 4. 生成期宏（不注册，只在预展开里处理）

| 宏 | 含义 |
|---|---|
| `{{ccore_msg_module}}` | 目标楼层的模块数据（管线现算，固定 `async-alone` 口径） |
| `{{ccore_msg_gen}}` | 当前正在生成的 generator 在该楼层已存的正文 |
| `{{ccore_msg_gen::<名称>}}` | 指定 generator 在该楼层已存的正文（无 `current` 特判） |
| `{{ccore_gen_refs}}` / `{{ccore_msg_refs}}` | 引用占位符：按提示词条目自己的 `refsMode` / `refsPrefix` / `refsSuffix` 展开 |
| `{{CONTINUITY_MODULE_DATA::latest\|current\|default\|<楼层>}}` | 旧写法带参锚点（保留兼容） |

---

## 5. 生效范围

| 使用场景 | 扁平名 | 命名空间（带参） | 生成期宏 |
|---|---|---|---|
| 世界书条目 / 提示词预设（**老**宏引擎） | ✅ | ❌（不会展开，原文漏进提示词） | ❌ |
| 世界书条目 / 提示词预设（**新**宏引擎） | ✅ | ✅ | ❌ |
| 生成内容提示词、追加指令（pipeline） | ✅ | ✅ | ✅ |
| 同上（raw） | ✅ | ✅ | ✅ |

> 带参宏的设计前提：**主要在我们的生成请求里使用**。世界书/预设里的带参写法依赖用户开启 ST 新宏引擎。

---

## 6. 三态口径（重要）

`getPromptMode()` 返回 `sync` / `async-body` / `async-alone`。

- **异步跟随正文（async-body）**：模块写在正文里，"正文后模块变更"没有意义 → 逐层宏（`ccore_module_data_diff_recent_N`、`::data::diff::*`）**按设计返回空**。
- `{{ccore_msg_module}}` 固定传 `async-alone`（取正文后模块），不跟随三态。
- `ccore_module::data*` 走 `getPromptMode()`。

改这一段前先读 `src/modules/promptGenerator.js` 的 `getPromptMode` / `filterModulesByMode`。

---

## 7. 引用包裹规则

`refsPrefix` / `refsSuffix` 定义在**提示词条目**上（不是 generator 上）。两条引用路径共用 `wrapRefTexts()`：

```
每条：[refsPrefix, 正文, refsSuffix] 三者去掉空串后用换行连接
多条之间：空行分隔
```

即前置文本后**必接换行**、后置文本前**必接换行**，且 prefix/suffix 为空时不留多余空行。

---

## 8. 注册机制

```js
// 新宏引擎（power_user.experimental_macro_engine = true）
ctx.macros.register(name, { category: 'continuity', aliases: [...], handler, list: true })

// 老宏引擎
ctx.registerMacro(name, fn)   // 0 参，正则是 {{name}} 精确匹配
```

- 新引擎下 `aliases` 让旧名出现在文档/补全里；老引擎下新旧名各注册一次。
- 命名空间宏（带参）用 **`list: true`** 收路径式参数，避免每次调用都触发"参数数量不符"告警。
  ⚠️ **不要写 `{ min: 0, max: null }`**：ST 校验 `typeof max !== 'number'` 会抛错（`null` 是 object），
  `registerMacro` 内部 catch 后返回 `null` → 宏**静默不注册**。这个坑踩过一次。
- 逐层宏数量在启动时算好，`getRegisteredRecentFloors()` 供 `promptInjector` 按同一范围生成注入点。

---

## 9. 注入通道（与世界书二选一）

入口：**编辑器 → 设置 → 全局提示词配置 → 宏注入方式**（`GlobalSettings.js` 渲染）。

存储：`extension_settings[扩展名].module_config.inject`（与模块配置同一个键，schema 在 `moduleConfigTemplate.js`）

```json
{
  "injectMode": "extension",
  "entries": {
    "prompt":   { "enabled": true, "order": 9997, "position": 1, "depth": 2, "role": 0, "scan": false },
    "order":    { "enabled": true, "order": 9999, "position": 1, "depth": 2, "role": 0, "scan": false },
    "guide":    { "enabled": true, "order": 9998, "position": 1, "depth": 1, "role": 0, "scan": false },
    "data":     { "enabled": true, "order": 2,    "position": 1, "depth": 9998, "role": 0, "scan": false },
    "perFloor": { "enabled": false, "order": 0,   "position": 1, "depth": 0, "role": 2, "scan": false }
  }
}
```

顶层 `injectMode` 一个总开关：

| 值 | 行为 |
|---|---|
| `extension`（默认） | `promptInjector` 把宏文本写进 `setExtensionPrompt`，并**自动把 `[CCore]` 从全局世界书摘除**（切回时自动加回） |
| `macro` | 什么都不做，交给世界书/预设里的 `{{ccore_module_*}}` 展开；`[CCore]` 保留在全局世界书 |

迁移：`inject` 键是后加的，加载时若发现 `module_config` 存在但没有 `inject`（老配置），
会补成 `macro` —— 那时只有世界书宏一条通道，不补就会变成「没摘除 [CCore] 却同时直注」的双注入。
只有全新安装（无 `module_config`）才落到默认的 `extension`。

`module_config.inject.entries` 是 `extension` 模式下的逐宏参数（`enabled` / `order` / `position` / `depth` / `role` / `scan`），`macro` 模式下不生效。

⚠️ ST 在新建/切换聊天时会执行 `clearChat()`，其中 `extension_prompts = {}` 会把注入点整体清空。
因此 `promptInjector` 除了启动时同步，还在 `CHAT_CHANGED` 与 `GENERATION_STARTED`（生成前）各补同步一次（幂等）。
世界书摘除/加回**只**跟随「注入方式」开关的保存动作，不在这两个事件里做。

---

## 10. 相关文件

| 文件 | 职责 |
|---|---|
| `src/core/macro/registry.js` | 扁平宏取值 + 双轨注册 |
| `src/core/macro/namespace.js` | 带参宏语法解析与分派（`ccore_module` / `ccore_generator` / `ccore_image`） |
| `src/services/image/imagePlanPromptCore.js` | 文生图规划与槽位修改提示词宏展开及默认模板 |
| `src/services/image/characterResolver.js` | 角色库/服装库 `[charlib]` / `[outfitlib]` 目录文本构建 |
| `src/core/macro/resolvers.js` | 取数解析器（模块数据 / 正文 / refs），注入给 variableReplacer |
| `src/core/macro/references.js` | `{{ccore_gen_refs}}` 占位替换 + `wrapRefTexts` |
| `src/utils/variableReplacer.js` | `expandPrompts`：自家宏预展开 → ST 全套宏 |
| `src/core/promptInjector.js` | setExtensionPrompt 注入通道 |
| `src/utils/worldBookUtils.js` | 世界书条目创建与老条目迁移 |
