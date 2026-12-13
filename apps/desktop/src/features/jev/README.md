# Jev 自动面板（`features/jev`）

**职责**：用积木 + 连线编辑当前工作流目录下的 `jev.json`（`JevAutomation`），不手写 JSON；自动保存，可运行/停止并看决策日志。
纯逻辑（编译 / 反编译 / 校验）在 `apps/desktop/src/lib/jev/jev-compile.ts`；数据契约在 `lib/jev/types.ts` / `lib/jev/jev-rpc.ts`。

## 挂载

工作流主编辑区：类型 = Jev 的工作流打开时，`GraphPane.tsx` 直接渲染 `<JevPanel embedded />`
（类型绑在文件上，清单 `workflow.json` 的 `type`；没有固定「Jev」页签）。
切换工作流时按 root 重新挂载面板，重新读该目录的 `jev.json`。

## 积木与端口

| 积木 | 输入端口 | 输出端口 | 配置 |
| --- | --- | --- | --- |
| 问题（选择题） | — | `answer` | 问法、固定选项 / 画面元素 |
| 问题（是/否） | — | `answer` | 问法 |
| 动作（点击） | `target` | — | 固定识别器 / 固定坐标（0~1）/ 来自问题答案 |
| 动作（滑动） | `direction` / `from` / `to` | — | 方向、起点、终点都可以固定或来自问题答案 |
| 动作（等待） | — | — | 毫秒 |
| 停止条件 | `stop` | — | noul 概率阈值 0~1 |

连线规则（画布拖拽时校验，非法不放行）：

- 选择题 `answer` → 动作 `target` / `direction` / `from` / `to`；
- 「是/否」问题 `answer` → 停止 `stop`；
- 连到 `target` / `direction` 时自动把动作的目标/方向来源切到「问题答案」，一个输入端口只保留一条连线；
- 画布选中节点/边后按 Delete/Backspace 或右栏「删除积木」可删。

编译后：`target/direction/from/to = {kind:'answer', questionId}`，`stop.questionId` 来自连线源；固定识别器 → `fixed-label`，坐标 → `fixed-point`。

左栏「模板 → 消消乐」一键生成：两个「选格子」选择题 + 一个 `from`/`to` 都来自答案的滑动动作，替换当前积木图；识别器默认全选，载入后取消分数/步数等非棋盘项。

## 保存与校验

- 改动先改本地图，300ms 防抖把编译结果写 `jev.json`（串行保存队列，回包不覆盖新草稿），没有手动保存按钮。
- 编译硬问题（答案引用未连线、停止接错问题、id 重复、空选项、坐标非法等）不写盘，原因走右下角 toast
  （和引擎/会话错误同一个出口，不再占面板一行错误条）；「还没放动作」「是/否问题没接停止」只拦运行，文档仍照常保存。
- 运行前 flush 并校验，保存失败/配置不完整不启动旧文档。

## 运行

- `jev.run.start` 带 `{deviceId, workflowRoot, provider:{baseUrl,model,apiKey}}`；provider 来自 `useJevModelStore`（设置 → Jev 模型），只在内存里用。
- 800ms 轮询 `jev.run.status`；`jev.run.stop` 带当前 `runId`，只停同一设备 + 同一工作流。
- **运行 / 停止按钮在中间栏顶部工具条**（和流程 / 行为树同一套 ▶ / ■，见 layout/WorkflowRunControl.tsx）；面板头部只留目标/识别器/间隔等设置与不可用原因。
- 运行中画布/详情/palette 全部锁编辑；没设备、没配置 Key 时运行置灰并给原因，Key 缺失时给可点击的「去设置 → AI 模型」。
- 运行中画布高亮最近执行的积木，头部「上次」显示最近一次动作/结果（日志里仍有完整决策链）。
- 底部决策日志订阅 event store 的 `jev_started/decision/answer/action/stopped`，按 `deviceId` + 当前 `runId`（`extra.runId`）过滤，新日志在上；头部可折叠（开始运行自动展开），也能拖分隔线改高度。

## 布局

- 三块都可拖：左模块栏（可收起）/ 画布 / 右详情（选中积木展开、取消选中收起），比例记在 `layout-specs`（`JEV_ROW_LAYOUT`）；
- 上下两块：积木区 / 决策日志（可折叠），比例记在 `JEV_LAYOUT`；
- 和流程模块同一套扁平样式：图标 + 类型徽标 + 名称 + 摘要，选中 brand 描边，不按类型上色；
- 模块栏单击追加到末尾，也可以直接拖到画布：按落点插入、记住坐标（`JevBlockDrag`）；拖拽后的那次 click 会被吞掉；
- 依赖问题答案但没接线的输入，卡上直接标「未接问题」；悬停卡右上角出现删除按钮。

## 文件

| 文件 | 说明 |
| --- | --- |
| `JevPanel.tsx` | 面板壳：三块可拖布局、折叠状态与运行编排 |
| `JevHeader.tsx` | 目标 / 识别器 / 参数分三行分组；运行状态与上次动作；运行/停止在顶部工具条 |
| `JevCanvas.tsx` | React Flow 画布：拖拽、连线校验、删除、坐标记忆、接收模块落点 |
| `JevNodes.tsx` | 三种积木节点卡与端口（扁平样式 / 未接问题徽标 / 悬停删除） |
| `JevPalette.tsx` | 左侧积木目录（单击追加 / 拖到画布） |
| `JevBlockDrag.tsx` | 模块栏 → 画布的指针拖放（Tauri/WebView2 兼容） |
| `JevInspector.tsx` | 右侧按类型配置（头部可关闭详情） |
| `JevDecisionLog.tsx` | 底部 `jev_*` 决策日志（可折叠、扁平配色） |
| `use-jev-editor.ts` | 加载、增删改、防抖自动保存、运行前校验（字段补丁在 `jev-editor-patches.ts`） |
| `use-jev-panel-layout.ts` | 三块布局的宽度/折叠状态（从面板壳拆出） |
| `jev-editor-patches.ts` | 问题/动作/停止字段的 patch 类型与纯函数 |
| `use-jev-run.ts` | 启动/停止与运行态轮询 |
| `jev-labels.ts` / `jev-positions.ts` | 界面文案与工作流私有坐标记忆 |

## 界面文案

- 类型名和工作流列表显示「AI」（引擎/文件仍是 `jev`），设置页签为「AI 自动」。
- 详情按「问题 / 选项」「动作 / 目标 / 滑动」「停止条件」分组。
- 空画布给「问题 → 动作（停止可选）」示意和两个起手模板。

## 验证

```bash
pnpm --filter @gamepilot/desktop exec vitest run src/lib/jev src/features/jev
pnpm --filter @gamepilot/desktop typecheck
pnpm --filter @gamepilot/desktop exec eslint src/features/jev src/lib/jev
```
