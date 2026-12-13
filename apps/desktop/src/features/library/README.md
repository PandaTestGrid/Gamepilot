# features/library — 工作区（工作区 › 工作流）

**职责**：管理"有哪些工作区、每个工作区里有哪些工作流"，
一个工作流 = 一个目录（`workflow.json` 清单 + 按类型的内容文件 + `templates/`）。

层级（契约 `docs/WORKSPACE-CONTRACT.md` **v4**，只有两层）：

- **工作区 = 项目，同一个东西**：用户自己选的一个文件夹，可以有多个（列表按最近使用排序，
  名字由用户输、默认预填文件夹名，持久化在引擎的 config.json）；
- **工作流**挂在工作区下面，可以有多个；**不再有「项目」这一层**；
- 接入一个空文件夹时引擎**什么都不建**；「没有当前工作流」「没有当前工作区」都是一等状态。

| 文件 | 职责 |
|---|---|
| `WorkspaceLibraryPane.tsx` | 右栏「工作区」Tab 的**外壳**：错误行（含"引擎是旧进程 → 重启引擎"）+ 工作区区域 + 底部「当前：…」 |
| `WorkspacePanel.tsx` | **右栏区域的本体（不是浮层/弹框）**：头部 搜索/设置/＋（添加工作区 ⌘O）、工作区列表（整行 = 展开/折叠，像树）、当前工作区下的工作流（类型 logo + 名字 + 相对时间 + 悬停改/复/删）、空态「＋ 新建工作流」 |

跨 feature 共用的部分已上移：`lib/window/native-dialog.ts`（原生选目录/选文件）、`lib/window/native-export.ts`（原生保存对话框 + 在文件管理器定位）、`lib/workflow/workspace-tree.ts`（树/路径/相对时间纯函数）、
`lib/workflow/workflow-io.ts`（兼容老 JSON 备份的导入）、`lib/workflow/workflow-name.ts`（命名规则纯函数）、`layout/run/WorkflowNameForm.tsx`（内联命名表单）。
本 feature 自己的备份编排在 `workspace/export-workflow.ts` / `workspace/import-workflow.ts`：导出把**整个工作流目录**（清单 + 内容 + `templates/` + 训练标注）打包成 .zip（引擎 `workflow.export` 负责，跳过 `.runs`），导入解压成当前工作区里的新工作流（重名自动加 `-导入`）；成功后 toast 显示完整路径 + 「打开所在文件夹」。

规则：

- **右栏只有一套列表**：`WorkspacePanel` 就是那个 Tab 的内容。曾经它是个浮层、旁边还有个
  `WorkspaceTree` 渲染同一批目录 —— 用户看到两份真相，两者都已收敛成现在这一套（树已删除）。
- **引擎是唯一真源**：工作区列表来自 `workspace.list`，工作流来自 `workspace.tree`，
  `workflow.*` 回当前工作区刷新后的工作流列表，`workspace.add` / `workspace.remove` 回整棵树
  （见 `stores/library.store.ts`）；界面不做本地乐观更新。
- 切换工作流走 `session.store.switchProject`（会热重载所有已连接设备的状态图并保留运行态）；
  切换工作区走 `workspace.add`（引擎把当前工作流一起切过去）。
- 「＋工作流」**要输名字才建**（内联表单，v4 明确不许"点一下直接建"），新建时还可以选类型
  （行为树 / Jev / 流程 → 决定默认打开策略编辑器 / Jev 编辑器 / 流程画布）；「＋」添加工作区是**两步**：
  ① 选文件夹（原生选目录，拿不到就手输绝对路径）→ ② 输工作区名字（默认预填文件夹名）→ 确认才登记。
- 删除工作区两个入口都要有：**删除（真删，不可恢复）** 与 **只从列表移除（不动文件）**；
  删除工作流走**行内二次确认**；浏览器原生 prompt / confirm 一律不用
  （Tauri webview 不可用）；真删须写明不可恢复。
- 删除是**真删除**（`shutil.rmtree`）：工作流目录；以及 `deleteFiles: true` 的整个工作区。
