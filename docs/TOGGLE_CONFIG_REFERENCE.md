# ST-Continuity-Core 开关与配置项对照表

所有顶层键均位于 SillyTavern `extension_settings['ST-Continuity-Core']` 下。

## 层级门控关系

1. **整插件总开关**：`extension_config.enabled` — 关闭时停用整个插件（入口按钮、模块系统、配图、自定义任务及全部界面增强）。
2. **领域/任务总开关**：
   - `module_config.enabled` — 控制模块系统（宏、注入、正则、汇总、小 `Cc` 模块菜单）。
   - `image_config.enabled` — 控制正文与番外配图（行内图渲染、小 `Cc` 配图入口，以及大 `Cc` 菜单「文生图工作台」入口）。
   - `phone_config.enabled` — 控制大 `Cc` 菜单「手机模式」入口。
   - `generator_config.generators[].enabled` — 控制各个自定义生成任务。
3. **子开关**：仅在对应上级开关开启时生效。

---

## 开关对照表

| 层级 / 所在位置 | 界面开关 / 选项 | 配置键路径 | 说明 |
| --- | --- | --- | --- |
| **总开关**（ST 扩展设置顶部） | 启用插件 | `extension_config.enabled` | 关闭时停用整个插件（入口、模块、配图、自定义任务、所有界面增强） |
| **内置任务**（生成任务 → 左侧列表） | 模块 | `module_config.enabled` | 模块系统独立总开关（宏/注入/正则/汇总/小 Cc 模块菜单） |
| **内置任务**（生成任务 → 模块 → 常规） | 运行模式（同步/异步） | `module_config.async.enabled` | `false`=同步跟随正文，`true`=异步正文后独立生成 |
| **内置任务**（生成任务 → 模块 → 常规） | 隐藏楼层包含 | `extension_config.module.includeHiddenMessages.enabled` | 提取模块时是否包含 `is_system` 隐藏楼层 |
| **内置任务**（生成任务 → 模块 → 常规） | 按钮类型（嵌入/浮动） | `extension_config.module.buttonType` | 大 `Cc` 入口按钮形态（`'embedded'` / `'floating'`） |
| **内置任务**（生成任务 → 模块 → 常规） | 智能折叠 | `extension_config.stFeatureEnhance.smartFold.enabled` | 模块卡片空白点击折叠 |
| **内置任务**（生成任务 → 模块 → 常规） | 接管正文其它折叠块 | `extension_config.stFeatureEnhance.smartFold.includeOtherDetails` | 是否同时接管主文档未标记 `<details>` |
| **内置任务**（生成任务 → 模块 → 常规） | 页签运行时 | `extension_config.stFeatureEnhance.tabGroup.enabled` | `data-cc-tabs` 页签切换运行时 |
| **内置任务**（生成任务 → 模块 → 注入） | 宏注入方式（自动注入/世界书宏） | `module_config.inject.injectMode` | `'extension'` / `'macro'` |
| **内置任务**（生成任务 → 左侧列表） | 配图 | `image_config.enabled` | 正文/番外配图总开关（控制行内图渲染、小 Cc 配图入口，开启时也显示大 `Cc` 菜单「文生图工作台」入口） |
| **内置任务**（生成任务 → 配图） | 结尾自动规划 | `image_config.prompt.autoGenerateOnMessageEnd` | 正文结束后自动规划配图 |
| **内置任务**（生成任务 → 左侧列表） | 小手机 | `phone_config.enabled` | 控制大 `Cc` 菜单「手机模式」入口 |
| **自定义任务**（生成任务 → 左侧列表） | 各自定义任务开关 | `generator_config.generators[].enabled` | 每个自定义生成任务的启停 |
| **功能增强**（ST 扩展设置） | 快捷回复优化 | `extension_config.stFeatureEnhance.quickReplyOptimize` | 单排横滑/拖拽平移 QR 栏 |
| **功能增强**（ST 扩展设置） | 发送键触发快捷回复 | `extension_config.stFeatureEnhance.sendHijack.enabled` | 配合 `.set` / `.label` |
| **功能增强**（ST 扩展设置） | 世界书条目绑定聊天 | `extension_config.stFeatureEnhance.worldBookBinding.enabled` | 世界书三态绑定开关 |
| **功能增强**（ST 扩展设置） | 提示词预设条目绑定聊天 | `extension_config.stFeatureEnhance.promptBinding.enabled` | 预设条目三态绑定开关 |
| **功能增强**（ST 扩展设置） | 预设绑定聊天 | `extension_config.stFeatureEnhance.presetBinding.enabled` | 聊天↔预设自动切换 |
| **功能增强**（ST 扩展设置） | 提示词条目扩展操作 | `extension_config.stFeatureEnhance.promptEntryActions.enabled` | 复制 / 插入空白 / 移除 |
| **功能增强**（ST 扩展设置） | 提示词条目搜索定位 | `extension_config.stFeatureEnhance.promptEntrySearch.enabled` | 列表顶部搜索栏 |
| **功能增强**（ST 扩展设置） | 保存差异提示 | `extension_config.stFeatureEnhance.presetSaveDiff.enabled` | 预设保存变动条数提示 |
| **功能增强**（ST 扩展设置） | 文生图工作台入口 | `nai_preset_config.enabled` | 智绘姬文生图工作台增强开关（需存在智绘姬扩展才显示大 `Cc` 菜单入口；与 `image_config.enabled` 为「或」关系，均受总开关控制） |
| **功能增强**（ST 扩展设置） | 智绘姬工作台入口 | `nai_preset_config.chatu8Launcher.enabled` | 发送栏智绘姬启动器按钮 |
| **功能增强**（ST 扩展设置） | 查看/隐藏范围内消息 | `extension_config.stFeatureEnhance.messageRangeView` | 魔杖菜单区间显隐入口 |
| **功能增强**（ST 扩展设置） | 消息导航条 | `extension_config.stFeatureEnhance.scrollToTop.enabled` | 配合 `.smoothScroll` / `.showPerMessageButtons` |
| **功能增强**（ST 扩展设置） | 图文阅读器 | `extension_config.stFeatureEnhance.chatReader` | 控制大 `Cc` 菜单「图文阅读器」入口 |
| **功能增强**（ST 扩展设置） | 便利便签 | `extension_config.stFeatureEnhance.memo.enabled` | 右下角悬浮便签 |
| **功能增强**（ST 扩展设置） | API 连接管理 | `extension_config.stFeatureEnhance.apiManager.enabled` | ST API 连接区注入多套配置面板 |
| **调试设置**（ST 扩展设置） | 显示调试日志 | `extension_config.debug.global` | 配合 `debug.logGroups` 细分分组 |
| **调试设置**（ST 扩展设置） | 拦截 AI 发送 | `extension_config.debug.interceptSend` | 组装完提示词后不实际发请求 |

---

## 独立 JSON 存储文件（`user/files/`）

除上述位于 `settings.json` 的配置外，大型结构化数据统一使用下划线命名独立存储：

- `ccore_prompt_library_store.json` — 提示词库
- `ccore_image_characters_store.json` — 文生图角色库与字段定义
- `ccore_image_outfits_store.json` — 文生图服装库
- `ccore_image_index_store.json` — 持久化媒体索引
- `ccore_post_actions_store.json` — 可复用提示词后置动作脚本
- `ccore_memo_store.json` — 便利便签数据

（读取时若新文件名不存在，会自动兼容读取旧版连字符 `ccore-*-store.json` 并迁移写入新文件名；旧文件保留不动可作备份。）
