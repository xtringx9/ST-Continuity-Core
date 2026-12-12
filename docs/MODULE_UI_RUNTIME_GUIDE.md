# 模块界面运行时使用指南（智能折叠 / 页签）

本文面向**修改模块配置与样式模板的使用者**，说明扩展内置的两套界面运行时怎么用、哪些地方需要自己写、哪些已经由扩展接管。后续若在界面上加「?」帮助入口，可以直接链接本文的各级标题。

适用版本：Continuity Core 2.0+（智能折叠与页签运行时为公共能力，随扩展加载）。

---

## 一、总览

| 运行时 | 作用 | 模板需要做什么 | 开关位置 |
|---|---|---|---|
| 智能折叠 | 点卡片空白处收起最近一层 `<details>`；summary 触摸滑动/双击防误触 | **什么都不用写**（自动生效） | 扩展设置 → 模块行为 → 智能折叠 |
| 页签 | 同一模块的多条条目折叠成页签栏，切换显示 | 在外层容器加 `data-cc-tabs` 及少量属性 | 扩展设置 → 模块行为 → 页签运行时 |

页签可用于两处：消息底部（`externalStyles`）和汇总弹窗（`containerStyles`）。目前已有 12 个模块同时接入了这两处。

两套运行时都是「**有标记才接管**」：

- 折叠：渲染模块样式时自动给 `<details>` 打 `data-cc-fold="auto"`，不需要模板参与；
- 页签：只有带 `data-cc-tabs` 的容器才会处理，没写标记的模板完全不受影响，可以继续使用自己的脚本。

关闭对应开关后：

- 折叠：点击空白不再收起；
- 页签：带标记的容器退化为「所有卡片平铺显示」，不建页签栏。

---

## 二、智能折叠

### 2.1 默认行为

- 卡片（`<details>`）展开时，点击**正文空白区域**收起这一层；
- 点击 `summary` 按浏览器原生行为切换；
- 点按钮、链接、输入框、`onclick` 元素、手型光标、`data-cc-fold-lock` 指定元素、滚动条、正在划选时**不会**误收；
- 手指在 `summary` 上滑动超过 10px 不切换；300ms 内双击只切换一次；
- 嵌套 `<details>` 只收**最近一层**；外层保持原状。

### 2.2 模板可选的退出/扩展

```html
<!-- 整张卡不参与折叠 -->
<details data-cc-fold="off">…</details>

<!-- 追加白名单：这些元素上点击不折叠 -->
<details data-cc-fold-lock=".my-btn, .my-select">…</details>

<!-- 只让某个区域退出（off 加在内容容器上） -->
<div class="my-content" data-cc-fold="off">…</div>
```

### 2.3 设置项

- **智能折叠**（默认开）：总开关；
- **同时接管正文内其它折叠块**（默认关）：开启后，正文 `.mes_text` 里**未标记**的 `<details>` 也会被收起。默认只处理模块样式注入的卡片，不影响其它界面。

### 2.4 旧脚本共存

模板里遗留的折叠脚本可以继续保留，两者不会重复折叠（运行时看到已闭合就跳过）。清理掉旧脚本后行为不变。

---

## 三、页签

### 3.1 最小接入（`<details>` 卡片）

只改模块的 `externalStyles`：

```html
<div class="module-data-container file-tabs-wrapper is-collapsed"
     data-cc-tabs
     data-cc-tabs-title="${displayName}">
  <div class="file-tabs-content">${customStyles}</div>
</div>
```

- 卡片是 `<details>` 时无需额外指定选择器（默认 `details`）；
- 页签名默认取卡片 `summary` 的文本；
- `${displayName}`、`${count}` 等占位符仍由样式合成阶段替换；
- 类名前缀从 `xxx-tabs-wrapper` 自动推断（示例为 `file`），运行时生成 `file-tabs-bar`、`file-tab-btn` 等类名。

### 3.2 卡片不是 `<details>` / 需要指定名称

```html
<div class="module-data-container file-tabs-wrapper is-collapsed"
     data-cc-tabs
     data-cc-tabs-title="${displayName}"
     data-cc-tab-card=".file-wrapper-v7"
     data-cc-tabs-name=".file-val-name">
  <div class="file-tabs-content">${customStyles}</div>
</div>
```

- `data-cc-tab-card`：卡片选择器（在内容容器内查找）；
- `data-cc-tabs-name`：页签名选择器（在卡片内查找），不写则取 `summary` 文本。

### 3.3 可选属性

| 属性 | 默认 | 说明 |
|---|---|---|
| `data-cc-tabs-title` | 空 | 栏标题，支持 `${displayName}` 等占位符 |
| `data-cc-tabs-blank` | `panel` | 点卡片空白：`panel` 收整栏 / `none` 交给折叠收最近一层卡片 |
| `data-cc-tabs-click-active` | `toggle` | 点当前页签：`toggle` 收展整栏 / `switch` 不动作 |
| `data-cc-tabs-expanded` | `false` | 初始是否展开整栏 |
| `data-cc-tabs-open-cards` | `true` | 内部 `<details>` 是否默认展开 |
| `data-cc-tabs-count` | `true` | 栏标题显示总条数 `(N)` |
| `data-cc-tabs-tab-count` | `true` | 每个页签按钮内显示该分组条数（`.xxx-tab-btn-cnt`） |
| `data-cc-tabs-all` | `true` | 是否在最前面追加「全部」页签并默认选中；`false` 关闭 |
| `data-cc-tabs-all-label` | `全部` | 「全部」页签的文字，同样按 `data-cc-tabs-maxname` 截断 |
| `data-cc-tabs-maxname` | `10` | 页签名截断长度 |
| `data-cc-tabs-prefix` | 自动推断 | 显式指定类名前缀 |

「全部」页签由运行时统一追加，所有模块都不在钩子里自己拼，`data-cc-tabs-all="false"` 对它们一致生效；运行时的「全部」固定包含所有卡片（含归档）。钩子若确实需要自定义成员或计数，仍可以返回 `key` 以 `__all` 开头的分组，运行时看到就不会重复追加（目前没有模块这么做）。条数默认取分组实际命中的卡片数，钩子给了 `count` 就以钩子为准（同名分组可共用一张卡片，此时分组条数之和会大于总条数）。

### 3.4 分组 / 自定义命名（可选）

默认「一张卡片 = 一个页签」。需要按拥有者、状态等分组时，在 `externalStyles` 里保留一小段脚本：

```html
<script>
(function () {
    var wrapper = document.currentScript.parentElement;
    wrapper.__ccTabsHooks = {
        // 返回 [{ key, label, count, cards }]；key 用于内容刷新后记住当前分组
        groupBy: function (cards) {
            var mine = cards.filter(function (c) { return !c.hasAttribute('data-archived'); });
            var archived = cards.filter(function (c) { return c.hasAttribute('data-archived'); });
            var groups = [];
            if (mine.length) groups.push({ key: 'mine', label: '我的', count: mine.length, cards: mine });
            if (archived.length) groups.push({ key: 'archived', label: '已归档', count: archived.length, cards: archived });
            return groups;
        },
        // 可选：自定义页签名
        labelOf: function (card, i) { return '条目 ' + (i + 1); }
    };
})();
</script>
```

- `groupBy` 里的 `cards` 是按 `data-cc-tab-card` 选出的元素数组；
- 返回空数组时运行时按「一卡一页签」回退；
- 钩子脚本必须早于运行时扫描执行（放在 externalStyles 内即可）。

### 3.5 样式（完全由模板提供）

运行时不带任何外观样式，只负责**结构、类名和交互逻辑**；页签栏样式写在模块自己的 `externalStyles` 里，和 state/item 的做法一致。

运行时按前缀生成这些类名（以 `file` 为例）：

| 元素 | 类名 |
|---|---|
| 栏 | `file-tabs-bar` |
| 标题区 / 名称 / 计数 | `file-tabs-header-title` / `file-tabs-name` / `file-tabs-count` |
| 分隔线 | `file-tabs-divider` |
| 页签容器 / 按钮 / 按钮计数 | `file-tabs-nav-box` / `file-tab-btn` / `file-tab-btn-cnt` |
| 左右箭头 / 折叠按钮 | `file-tabs-arrow left|right` / `file-tabs-toggle` |

插件最少需要这几条规则（其余按需美化）：

```css
.file-tabs-wrapper.is-collapsed .file-tabs-content {
    display: none;
}
.file-tabs-bar {
    display: flex;
    align-items: center;
    gap: 4px;
}
.file-tabs-nav {
    display: flex;
    gap: 4px;
    overflow-x: auto;
}
.file-tab-btn.active {
    font-weight: bold;
}
```

运行时会自动处理：

- 收起整栏时给容器加 `is-collapsed`（内容区是否隐藏由上面的 CSS 决定）；
- 页签溢出时给 `nav-box` 加 `has-overflow` 并显示左右箭头，支持鼠标拖拽平移与滚轮横向滚动；
- 内容刷新后重新收集卡片，并按分组的 `key` 恢复当前页签。

### 3.6 已接入示例

| 模块 | 前缀 | 卡片选择器 | 页签名 |
|---|---|---|---|
| 状态 / 自问 | `stat` | `details` | 角色名选择器 |
| 物品 | `item` | `.item-capsule` | 拥有者/归档分组钩子 |
| 文件 | `file` | `.file-wrapper-v7` | `.file-val-name` |
| 账号 | `acc` | `details` | `.acc-name-text` |
| 实力档案 | `combat` | `details` | `.combat-cap-char` |
| 行程 | `task` | `.task-ribbon-container` | `.task-char` |
| 约定 | `pact` | `.pact-ribbon-container` | `.pact-char` |
| 伏笔 | `seed` | `.seed-ribbon-container` | `.seed-char` |
| 羁绊 | `bond` | `.rel-ribbon-container` | `src` + `dest` 双分组 |
| 角色信息 | `char` | `details` | `.char-cap-name` |
| 地点信息 | `loc` | `details` | `.loc-cap-name` |
| 消息 | `msg` | `.msg-row` | 会话钩子（群名 / 私聊双方） |

以上模块的 `externalStyles`（消息底部）与 `containerStyles`（汇总弹窗）都带有页签外壳，样式各自维护。页签栏统一以「全部」开头（默认选中），每个页签按钮后面跟该分组的条数（`.xxx-tab-btn-cnt`），与物品原先的呈现一致。消息模块是例外：它是正文内输出，只在汇总弹窗里有页签，消息正文和消息底部没有。

这些容器都不写 `data-cc-tabs-blank`，即默认 `panel`：点卡片里的非交互空白会收起整个页签栏，而不是只收当前卡片；`details` 卡片的 `summary` 和其它交互元素仍按原逻辑处理。

其中 `combat` / `task` / `pact` / `seed` 的页签按角色分组：从卡片的 `.xxx-char` 文本解析人名（支持 `/`、`、`、`,`、`;`、`&`、`|` 分隔，多人卡片会出现在每个相关页签下）；`bond` 同时按 `src` 与 `dest` 分组，点任意一方的页签都能看到对应的羁绊。

`pact` / `seed` / `task` / `bond` / `file` 还会把状态为 `archived` 的卡片收进紧跟在「全部」后面的「已归档」页签：`pact` / `seed` / `task` 读卡片上的 `data-status`，`bond` 读卡片上的 `data-bond-status`，`file` 读隐藏数据舱里的 `.file-val-status`（兼容渲染出的 `.is-archived`）。归档卡片不再出现在角色/文件页签里，「全部」仍包含它们；没有归档卡片时不显示这个页签。

消息（`msg`）的页签按会话分组：群聊用 `plat + 群名`，私聊用 `plat + 排序后的 sender/dm`（双向消息合进同一个页签）；`grp`、`dm` 都为空时用 `mems` 成员集合兜底。标签是 `群·群名`、`私·A↔B`，同名不同平台会补 `·平台`。页签按会话最后一条消息的时间倒序（最近活跃在前），「全部」仍是最前；消息计数即该会话的消息条数。只有汇总弹窗生效：正文内输出没有模块级容器，消息底部也没有模块级外壳。

### 3.7 限制

- 页签依赖**模块级分组渲染**：消息底部走 `externalStyles`，汇总弹窗走 `containerStyles`；正文内联是逐卡片插入的，没有模块级容器，**没有页签**；
- 汇总弹窗的条目范围是**整段聊天历史**（不是单条消息），所以汇总里的页签数量可能很多；需要「只看最新/本条」时不要依赖汇总页签；
- `containerStyles` 的页签容器默认不带 `is-collapsed`：页签运行时可正常收起展开；运行未注入的场景（如手机模式）会退化为平铺卡片，不会把内容隐藏；
- 页签运行时不会替模块执行卡片内部脚本：卡片自己的渲染/交互脚本照常运行。

---

## 四、兼容与排查

### 4.1 不会互相打架的写法

- 页签容器加 `data-cc-tabs`，不要再自己写「点空白收整栏」的捕获监听；
- 不要在卡片 `summary` 上再绑触摸/双击守卫（折叠运行时已统一处理）；
- 需要自定义卡片内交互时，用事件委托或 `onclick`，并保证这些元素满足折叠/页签的交互白名单（`button`/`a`/`input`/`[role=button]`/`[onclick]`/手型光标）；
- 自定义页签脚本仍然可用：**不要加 `data-cc-tabs`** 即可完全绕过运行时。

### 4.2 常见问题

| 现象 | 排查 |
|---|---|
| 页签栏没出现 | 容器是否有 `data-cc-tabs`；消息底部看 `externalStyles`、汇总看 `containerStyles`；页签开关是否开启 |
| 有栏但页签为空 | `data-cc-tab-card` 选择器是否匹配到卡片；卡片是否在 `.xxx-tabs-content` 内 |
| 页签名都是「条目 N」 | 卡片没有 `summary` 或 `data-cc-tabs-name` 选择器未命中 |
| 点卡片空白把整栏收了 | 这是 `data-cc-tabs-blank="panel"` 的默认行为；改为 `none` 则交给折叠收卡片 |
| 点交互元素误收整栏 | 确认该元素是 `button`/`a`/`[onclick]`/手型光标；否则加 `data-cc-tabs-blank="none"` 或在折叠里用 `data-cc-fold-lock` |
| 关掉页签开关后卡片全平铺 | 预期行为，重新开启即可恢复 |
| 旧模板的页签脚本仍在跑 | 旧脚本与新运行时可以共存；确认模板**没有** `data-cc-tabs`，否则会双绑 |

---

## 五、给后续模块加页签的检查清单

1. `externalStyles` 里写外层容器 + `<div class="xxx-tabs-content">${customStyles}</div>`；
2. 容器加 `data-cc-tabs`、`data-cc-tabs-title="${displayName}"`；
3. 卡片是 `<details>` 可省略选择器；否则加 `data-cc-tab-card`；
4. 名称取不到时加 `data-cc-tabs-name`；
5. 自己在 `externalStyles` 里写 `.xxx-tabs-*` 样式（运行时只提供结构、类名和逻辑）；
6. 需要分组时加一小段 `__ccTabsHooks.groupBy`；
7. 不要重复实现折叠/收栏逻辑；空白点击语义用 `data-cc-tabs-blank` 表达。

---

## 六、变更记录

- **页签运行时**：state / selfqa 删除两份完全相同的内联页签脚本，改为 `data-cc-tabs` 标记接管；item 保留分组钩子；file / account / combat 新增页签外壳。
- **智能折叠**：summary 触摸/双击守卫并入运行时；交互元素、滚动条、选区防误触统一实现。
- 两套运行时的开关都在 扩展设置 →「模块行为」。
