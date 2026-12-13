# 冻结契约 v4：工作区（= 项目）› 工作流

> **v6 磁盘布局修订（2026-11）**：工作流目录拆成
> **`workflow.json` 清单（所有类型都有，也是工作流身份）** + 按类型内容文件
> （流程 `graph.json`、行为树 `policy.json`、Jev `jev.json`）+ `templates/`。
> 行为树 / Jev 工作流目录里**没有** `graph.json`；老工作流（只有 `graph.json`）在加载时
> 自动迁移。RPC 契约不变：`graph.get` / `graph.save` 仍收发**合并文档**。
> 布局与迁移规则见 §1、§2.2、§2.3。

> **v4 覆盖 v1/v2/v3 的层级与命名 —— 中间那层「项目」取消。**
> 用户原话：「我更正一点：**工作区就是项目，项目也是工作区**，工作区里面添加的是**工作流**，
> 工作添加要输入名字不是直接添加。」
> 拍板：**不要默认工作流（完全空着开始）**。
>
> **v5 修订（用户 2026-10 原话）**：
> 「我理解这东西应该很简单……工作区支持电脑拖进来一个文件夹，就是个工作区，
>  **就像 deepseek 侧边栏一样，在工作区下面添加一个会话一样**」；
> 「工作区的目录后面不是跟的添加按钮，竟然是个打开 —— 这是谁给你的需求？」；
> 「选择工作区就是调用一个系统文件夹」。
> 于是 v4 的三条被推翻：
> 1. **添加工作区是一步**：挑中文件夹 → 直接 `workspace.add`（显示名默认取文件夹名，之后可改）——
>    v4 的"第二步输名字"和"不许选完就默默加进去"作废；
> 2. **+ 从 Finder 拖一个文件夹进来 = 同一个动作**（webview 拖拽事件给真实路径）；
> 3. **点工作区名字 = 切过去**（v4 的「打开」按钮删除）；**行尾的 ＋ = 在这个工作区里新建会话 = 一张状态图**。
>    ＋ **先弹输入框让你起名**，提交了才建（这一条 v4 本来就是对的：
>    期间试过"点一下自动命名『新会话』"，用户当场否掉 —— "一点后让用户输入名字不行么"）。
> 4. **删除改成真删除**（2026-10-12）：不再有 `.trash` / 全局回收站 —— `workflow.delete` 与
>    `workspace.remove { deleteFiles: true }` 直接删目录；响应字段 `trashed` → `removed`，
>    `workspace.list/add/remove` 去掉 `trashRoot`（`PROTOCOL_VERSION = 2`）。
>    界面用**行内二次确认**兜风险，确认文案必须写明"删除后不可恢复"。
>    文件被占用（Windows 上运行中的 `.runs/.../trace.jsonl`）删不掉时：先删 `workflow.json`
>    （老布局是 `graph.json`）让它不再是工作流，其余能删的继续删、剩下的等占用解除 —— 界面视为已删除，
>    不留半截工作流，也不把这种残留伪装成"读不到工作区"。
> 这份文件是唯一事实来源；v1–v3 里没被 v4 改到的（禁止 `window.prompt`、
> 配置持久化、没有当前脚本是一等状态）继续有效。

## 0. 层级与词汇（最终版）

```
工作区（= 项目，同一个东西；用户选的一个文件夹，可以有多个）
└── 工作流（= 一个目录 = workflow.json 清单 + 按类型的内容文件 + templates/，可以有多个）
```

- **不再有「项目」这一层**：UI、RPC、磁盘、文档里都不要再出现"项目"当层级名。
- **不再有「脚本/任务/状态图」当层级名**，统一叫 **工作流**（内部类型名用 `workflow`）。
  （画布上仍然是状态图，那是图形本身的叫法，不是目录层级。）
- 工作区可以在列表里有多个；同一个工作区里可以有很多工作流。

## 1. 磁盘与配置

```
<用户选的文件夹>/                       ← 工作区根
├── 斗技/                             ← 工作流 = 一个目录
│   ├── workflow.json                 ← 清单（所有类型都有）：version 2 / type / defaults / recognizers / variables
│   ├── graph.json                    ← 仅流程：flow / nodes / edges
│   └── templates/
├── 行为树甲/
│   ├── workflow.json
│   ├── policy.json                   ← 行为树内容
│   └── templates/
└── 御魂/
    └── ...
```

- **接入一个空文件夹时什么都不建**（连「默认项目」也不建了）。完全空着，等用户「＋工作流」。
- 工作流 = 含 `workflow.json` 清单的**直接子目录**；兼容期只含老 `graph.json` 的目录也算
  （加载时迁移，见下）；隐藏目录（`.` 开头，老版本留下的 `.trash` 也在这类里）不算工作流。
- **磁盘布局**：
  - `workflow.json` = 清单，**所有类型都有，也是工作流身份**：
    `{"version": 2, "type": "flow"|"policy"|"jev", "defaults": {…}, "recognizers": {…}, "variables": {…}}`；
  - `graph.json` = **只有流程内容**：`{"version": 1, "flow": {"steps": […]}, "nodes"?: […], "edges"?: […]}`；
    行为树 / Jev 工作流目录里没有它；
  - `policy.json`（行为树）/ `jev.json`（Jev）内容文件不变；`templates/` 所有类型共用。
- **老工作流（只有 `graph.json`，清单字段也混在里面）自动迁移**：加载时拆成
  `workflow.json`（type / defaults / recognizers / variables）+ 必要时保留 `graph.json`
  （有真实 `flow.steps` / 老 `nodes` / `edges` 才保留；上一版自动塞的「定时触发」不算用户内容）。
  老 `defaults.workflow_type` 移进清单的 `type`，不再写回。类型为行为树 / Jev 的老目录如果
  确实有真实流程或 `nodes`/`edges`，`graph.json` 会原地保留以不丢数据。
- 配置持久化不变（v3 §1）：`config.json` 里 `{ active, workspaces }`，按最近使用排序，
  `GAMEPILOT_CONFIG_DIR` 换配置目录，`GAMEPILOT_WORKSPACE_DIR` 覆盖 active 且跳过配置读写。
  **v4 追加 `names`**（工作区显示名要活过重启，而空文件夹里不能放任何文件）：

  ```json
  {
    "active": "/Users/me/Documents/game-a",
    "workspaces": ["/Users/me/Documents/game-a", "/Users/me/Documents/game-b"],
    "names": { "/Users/me/Documents/game-a": "我的工作区" }
  }
  ```

  `names` 缺失/没有对应项 → 退化成 `basename(root)`；老配置（没有 `names`）必须能正常加载。
  `workspaces` 仍是**绝对路径数组**（顺序 = 最近使用），不是对象数组。

## 2. RPC 契约

### 2.1 工作区层

| 方法 | 参数 | 返回 |
|---|---|---|
| `workspace.list` | `{}` | `{ active, recommended, items: [{ name, root, active, exists }] }` |
| `workspace.add` | `{ dir, name?, create? }` | `{ root, name, tree, current, items }` |
| `workspace.remove` | `{ dir, deleteFiles? }` | `{ active, items, tree, current, removed }` |
| `workspace.tree` | `{ root? }` | `{ root, workflows: [{ name, root, nodes, edges, recognizers, templates, modified, trigger, type }] }`（带 `root` = 只读那个工作区，不改当前） |

- **`workspace.add` 新增 `name?`**：用户在界面上输的名字。省略/空白时退化成 `basename(dir)`。
  - `name` 只是**列表里显示的名字**，不要求等于目录名（目录名不能被随便改）；重名时在列表里允许，
    但 `workspace.remove` 用 `dir` 定位，所以不会歧义。
  - 同一个 `dir` 再加一次 = 幂等：把它提到最前、设为当前，**名字更新成这次传的**（用户可能是来改名的）。
  - `create` 默认 `true`（目录不存在就建）；`create: false` 且不存在 → 报「工作区目录不存在: <路径>」。
  - 只接受绝对路径或 `~` 开头（相对路径报错）。
  - **不建任何目录内容**（空文件夹保持空着）。
- `workspace.remove`：`deleteFiles: true`（默认）→ 整个目录**真删除**（`shutil.rmtree`），回 `removed`；`false` → 只移出列表，
  `removed` 回空串。移掉当前 → 切列表里下一个还存在的；列表空了 → `active: null`。
- `recommended` 同 v3；`trashRoot` 已随回收站一起去掉。

### 2.2 工作流层（**由 `script.*` 改名而来**）

| 方法 | 参数 | 返回 |
|---|---|---|
| `workflow.create` | `{ name, type? }` | `{ created, current, items }` |
| `workflow.rename` | `{ dir, name }` | `{ root, current, items }` |
| `workflow.duplicate` | `{ dir, name? }` | `{ created, current, items }` |
| `workflow.delete` | `{ dir }` | `{ removed, current, items }` |
| `workflow.export` | `{ dir, target }` | `{ target, files, bytes }` |
| `workflow.import` | `{ path, name? }` | `{ created, current, items }` |

- **`name` 必填**（`workflow.create`）：界面会弹输入框；省略时报「缺少参数 name」。
  `duplicate` 的 `name` 可省（自动「<原名>-副本」）。
- **`type` 可选**（`workflow.create`）：`policy`（行为树）/ `jev`（Jev 自动）/
  `flow`（流程，**默认**）；省略时按 `flow` 建。类型落盘在 **`workflow.json` 清单的
  `type`**；非法值报「未知的工作流类型：<值>（可选 policy / jev / flow）」。
  - `flow`：写 `workflow.json` + `graph.json`（带默认的「定时触发」步骤）；
  - `policy` / `jev`：写 `workflow.json` + 一份**类型占位内容文件**：
    `policy.json` / `jev.json`，内容暂时是 `{}`（还没搭树/还没配置，读取时按"空"处理）。
    目录里**一眼就能看出类型**（`graph.json` = 流程、`policy.json` = 行为树、`jev.json` = Jev），
    不用打开清单猜；编辑器第一次保存时用真实内容覆盖这份占位文件。
  - 类型不是"另一个文件替换 graph.json"，而是决定主编辑器与有哪些内容文件。
  - **类型绑在文件上**：`jev.save` / `policy.save` 只接受清单 `type` 与之匹配的工作流，
    拒绝把另一种类型的文档写进当前目录；老版本编辑器对所有工作流开放留下的**空残留**
    （默认 `jev.json` / 空 `policy.json` / 只有自动触发块的 `graph.json`）在加载时自动清掉，
    **有真实内容的外来文档不动**（避免丢数据），导出时照常打包。
- 工作流建在**当前工作区根**下：`<工作区根>/<名字>/`。没有当前工作区 → 报「请先选择工作区」。
- `create` / `duplicate` 建完**切过去**（`current` = 新 root）。
- `items` = 当前工作区里的工作流列表（`{name, root, nodes, edges, recognizers, templates, modified, trigger, type}`）。
- `delete` 删的是当前工作流 → 切到剩下的第一个；一个都不剩 → 保持"没有当前工作流"。
- 名字规则沿用 `library.validate_name`（1~64、禁 `/ \ : * ? " < > |`、不以 `.` 开头结尾），中文报错。
- **导出 / 导入是「整个工作流目录」级别的备份（zip），不是一份图 JSON**：
  - `workflow.export { dir, target }`：`dir` 必须是工作流目录，`target` 是保存对话框选好的
    **绝对路径**（不是 `.zip` 结尾就补上，父目录不存在就建）。zip 里**顶层目录 = 工作流目录名**，
    目录内保持相对路径：`workflow.json` + 按类型内容文件 + `templates/` + `annotations.json` /
    `annotations/` 全都在包里；**跳过** `.runs/`（执行证据：大、可能被占用）、`__pycache__/`、
    `*.tmp`；符号链接不跟随（跳过，不把目录外的文件打进包）。**空的外来类型文档也不打包**
    （流程目录里遗留的默认 `jev.json`、空 `policy.json {}`）；非空的外来文档照常保留。
    先写临时文件再原子替换，返回 `{target, files, bytes}`。
  - `workflow.import { path, name? }`：解压成**当前工作区根下的新工作流**并切过去。包根上或
    **唯一顶层目录**里有 `workflow.json`（老布局 `graph.json` 也算）才认，否则报「压缩包里没有工作流」；
    `name` 省略时用 zip 文件名（去 `.zip`），文件名非法退化成「导入的工作流」，重名自动
    「<名字>-导入」「<名字>-导入2」……，**绝不覆盖**已有工作流。解压前整包校验绝对路径 / 盘符 /
    `..` / `\` / 符号链接条目（拒绝），失败清理解压到一半的目录。老布局只有 `graph.json` 的包也可以
    （加载时迁移）。

**下线的**：`project.list` / `project.create` / `project.rename` / `project.delete` 全部删除
（那一层没了）；`project.get` / `project.set` **保留**（当前工作流的读取/切换，语义不变）。

### 2.3 工作流摘要字段

```json
{ "name": "斗技", "root": "/abs/path", "nodes": 3, "edges": 2,
  "recognizers": 4, "templates": 5, "modified": 1760000000,
  "trigger": { "type": "schedule", "params": { "at": "09:00" } },
  "type": "flow" }
```

`modified` = `max(workflow.json / graph.json / policy.json / jev.json mtime, 工作流目录 mtime)`
的 epoch 秒（面板显示「10 分钟」用）。

`type` = 工作流类型（`policy` / `jev` / `flow`）：以 `workflow.json` 清单的 `type` 为准；
老数据没有清单时按**内容**推断 —— 有真实 `flow.steps`（或老 `nodes` / `edges`）→ `flow`；
否则有 `policy.json` → `policy`，否则有 `jev.json` → `jev`，否则 `flow`。
（只看 policy.json / jev.json 会把「流程工作流 + 额外 Jev 文档」错判成 Jev。）
清单读不回来的兜底项同样按内容推断。

### 2.4 「没有当前工作流」仍是一等状态

`project.get` → `{ root: "", graphPath: "", nodes: 0, edges: 0, recognizers: 0, templates: 0, type: "" }`；
有当前工作流时 `graphPath` 是**清单文件** `<root>/workflow.json`（老布局在加载时自动迁移后同样），
`type` 是清单里的工作流类型 —— 界面按它决定主编辑区打开哪个编辑器（切工作区后
即使工作区列表还没刷新也不会把 Jev / 行为树按流程打开）。
写盘类调用报中文「还没有选择工作流」；界面在图区显示空图、右栏显示 §3.1 那个区域，不报错。

## 3. 前端 UI 契约

### 3.1 右栏「工作区」区域（`features/library/WorkspacePanel.tsx`）

**这个区域就是右栏第一个 Tab 的全部内容 —— 不是浮层、不是弹框、没有"打开/关闭"。**
（历史坑：曾经这里是「树 + 一个浮层面板」两份东西在列同一批目录，用户看到两份真相；
树已删除，只有这一套列表。）

```
工作区                        🔍  ⚙  ＋        ← 区域自己的头；＋ = 添加工作区（⌘O）
📁 阴阳师                       ──            ← 工作区行：普通行（不高亮、不变蓝），点名字 = 切过去
   ▤ 斗技                24 分钟              ← 工作流行：类型 logo + 名字 + 右对齐相对时间
   ▤ 是的发生地发        24 分钟              ← 当前那条：类型 logo 用品牌色 + 整行低对比浅底
📁 默认                                        ← 没有"底部固定项"了（那会和列表里的目录重复成两个"默认"）
```

- **顺序 = 登记顺序**：切换工作区**不会**把它挪到列表最上面（用户明确要求）；新加的工作区追加在末尾。
- **工作区行**：箭头（`aria-expanded`）管**自己这一行**的展开/收起——每个工作区各自独立，
  展开/收起一个**不会**动其它工作区的状态（默认全部展开）；`workspace.tree { root }` 只读拉取
  每个工作区的工作流，所以非当前工作区也能直接展开看内容，不用先切过去。
  **点名字 = 切到这个工作区**（已经在这个工作区里 → 点名字就是展开/收起，和 IDE 一样）；
  折叠时右边显示「N 个工作流」；行尾悬停出 **＋**（在这个工作区里新建会话）。
- **非当前工作区里的工作流**：点名字 = 先 `workspace.add` 切过去、再打开那个工作流（一次性完成）。
- 头部的添加入口是**看得见的文字按钮**「＋ 添加」（只放一个 ＋ 图标时用户找不到）。

- 工作流行名字前面是**类型 logo**（行为树 / Jev / 流程 各一个图标，像代码编辑器的文件图标；
  老工作流没有 type 字段时按流程兜底），完整类型名在 hover 的 title 里。悬停出「改 / 复 / 删」三个小图标（内联表单 + 行内二次确认）；点名字 = 切过去。
- **有工作区但一个工作流都没有**时，区域里直接给「＋ 新建会话（= 一张状态图）」——
  这就是契约 §3.3 空态的唯一落点（原 `WelcomeCard` 已删除，避免两处入口）。
- `＋` 新建会话**先弹输入框**（`WorkflowNameForm`，自动聚焦）：名字是你自己认这张图的方式；
  提交才 `workflow.create { name }`，取消就什么都不建。引擎侧**名字必填**，不会替你起名。
- 仍然**绝对不许 `window.prompt`**。

### 3.2 工作区面板（`features/library/WorkspacePanel.tsx`）

```
┌────────────────────────────────────────────────┐
│ 工作区                    🔍  ⚙  [＋ 添加]      │  ← 添加是**文字按钮**（只放图标时用户找不到）
├────────────────────────────────────────────────┤
│ ▾ 📁 my-game-bot                            ＋ │  ← 点名字 = 切过去；悬停的 ＋ = 新建会话（弹框起名）
│      ▤ 斗技                        刚刚        │  ← 会话（= 一张状态图）：类型 logo + 名字 + 相对时间
│      · 御魂                      10 分钟       │
│ ▾ 📁 game-b                2 个工作流       ＋ │  ← 非当前也能展开（各自独立，互不收起）；悬停出 ＋
│      ▤ 百鬼夜行                    2 天         │  ← 点名字 = 先切到 game-b 再打开它
└────────────────────────────────────────────────┘
```

- **＋ / ⌘O / 拖拽（添加工作区）都是一步**：挑中文件夹 → 直接 `workspace.add`
  （`open({directory:true})` 动态 import + try/catch；拿不到原生对话框就退回**手输绝对路径**输入框，
  并在日志里记一行说明为什么退化）。显示名默认取文件夹名（引擎行为），之后随时可改。
- **从 Finder 拖一个文件夹进侧栏** = 同一个动作（`getCurrentWebview().onDragDropEvent` 给真实路径；
  一次拖多个就逐个登记，最后一个成为当前）。拖动中侧栏顶部显示「松手就把它添加为工作区」。
- 点工作区名字 → `workspace.add { dir, name }`（幂等，沿用已知名字）→ 列表刷新、当前会话跟着换。
- 搜索：按名字过滤工作区 + 工作流。
- 设置（⚙）：移除当前工作区两个选项（**删除** / 只从列表移除），**行内二次确认**，
  真删那条的确认文案必须写明"删除后不可恢复"。
- `exists: false` 的工作区灰掉 + 标「目录不存在」+ 提供「从列表移除」。
- **一个工作区都没有**时：区域里一个主按钮「＋ 添加工作区」。（以前还有个「用默认工作区」次按钮，已删）

### 3.3 空状态（中间栏开始页）

条件：中间栏**没有打开的工作流标签**（全部关掉、或还没有任何工作流可选）。

- 中间栏画布位置显示开始页 `features/graph/GraphStartPage.tsx`：
  三张卡「打开工作区 / 新建工作流 / 导入工作流」，下面「最近」（登记过的工作区）与
  「历史」（打开过的图，`gamepilot.workflow-history.v1`，关标签/重启都还在）。
- 冷启动先给开始页；点「最近 / 历史」里一条就进图并收起，打开任何工作流也一样。
  **面板头上不加额外按钮**（此前试过「继续上次」，用户否掉）：关掉全部标签时开始页再出现。
- **没有 SSH**：这是本机自动化工作台（adb / iOS / 本机窗口），不存在远程连接卡片。
- 「打开工作区」先走系统文件夹选择器；拿不到就在原地给出绝对路径输入框（不静默失败）。
- 「导入工作流」= 选一个**合并后的工作流 JSON**（`graph.get` 那份）→ 起名字 →
  在当前工作区下建新工作流并写入；导入只还原图与识别器定义，模板图与
  `policy.json` / `jev.json` 内容不在这个文件里。写盘失败会把刚建的空目录删掉，不留打不开的壳。

- 落点在 §3.1 那个区域里：一句「这个工作区还没有工作流」+ 一个「＋ 新建工作流（输名字）」按钮，
  点开 `WorkflowNameForm`，输名字才建。
- 独立的 `WelcomeCard.tsx` **已删除**（区域里已经有出路了，两处入口就是两份真相）。
- 一个工作区都没有时：区域里是「＋ 添加工作区」主按钮（没有「默认工作区」那个次入口了）。

### 3.4 顶部目录菜单（`layout/ProjectMenu.tsx`）

保留路径输入 + 「切换到此目录」+ 当前工作区的工作流列表；新建工作流走内联表单。

## 4. 验收标准

1. `cd engine && .venv/bin/python -m pytest -q` 全过，**≥ 268**（v3 结束时 268）；ruff / mypy(strict) 干净。
2. `cd apps/desktop && node_modules/.bin/vitest run` 全过，**≥ 376**；`tsc --noEmit`、`eslint .` 干净。
3. `apps/`、`engine/src/` 里搜下面这些**零命中**：
   `script\.(create|rename|delete|duplicate)`、`project\.(list|create|rename|delete)`、
   `默认项目`、`默认工作流`、`默认脚本`、`＋工作区`、`window\.prompt`。
4. **端到端可重复跑**（真实引擎子进程 + 临时目录 + 隔离配置目录）：
   - 空配置 → `active: null`、`items: []`
   - `workspace.add` 一个**空临时目录** + 名字「我的工作区」→ 磁盘上**一个文件都没有**
     （不许出现 `默认项目/`、不许有 `workflow.json` / `graph.json`），列表里名字是「我的工作区」而不是目录名
   - 同目录再 add 一次 + 新名字 → 幂等且名字被更新
   - `workflow.create { name: "斗技" }` → `<工作区>/斗技/workflow.json` + `graph.json` 出现并切过去
   - `workflow.create { name: "行为树", type: "policy" }` → 只有 `workflow.json`，没有 `graph.json`
   - 只有老 `graph.json` 的目录 → 加载时迁移出 `workflow.json`（有真实内容才保留 `graph.json`）
   - 再来一个 + 切换 + 改名 + 复制 + 删（校验目录真的没了）
   - `workspace.remove { deleteFiles: true }` → 目录真的被删掉
   - **重启进程** → 列表、名字、active、当前工作流都记得
   - 删掉最后一个工作流 → `project.get` 的 `root` 是空串，不崩
5. 界面文案里不再出现"项目"当层级名（`README.md`、`docs/rpc.md` 同步）。
