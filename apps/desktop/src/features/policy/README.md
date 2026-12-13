# 策略树面板（`features/policy`）

**职责**：编辑当前工作流目录下的独立 `policy.json`（树形实时决策）。工作流清单（类型/识别器/默认值）在 `workflow.json`；行为树工作流没有 `graph.json`。两者并存、互不转换。
纯逻辑（解析/校验/布局/运行态/RPC）在 `apps/desktop/src/lib/policy/`，本目录只做 UI 与编排。

## 挂载点

策略编辑器是**行为树类型**工作流的主编辑器：打开这类工作流时 `GraphPane.tsx` 直接渲染策略树（类型绑在文件上，清单 `workflow.json` 的 `type`；没有固定「策略」页签）。切换工作流时，面板改读该工作流目录下对应的文件；空策略**默认就有一棵入口树**（Root 透明入口 → 空选择器，Root 卡片标「根」，等同流程画布默认的启动器），也可以从「识别后处理」或「顺序流程」模板整体替换；模板中的条件和动作引用识别器，需按当前工作流实际名称替换。旧策略（根不是 Root）打开时自动包一层 Root 并保存一次。

## 节点与配置

左栏按 **控制节点（组合节点）/ 修饰节点 / 叶子节点** 分组。不再有「参数 JSON」：每种节点直接配置自己能跑的字段。

| 节点 | 配置 |
| --- | --- |
| Root（固定入口） | 透明节点，只挂 1 个顶层逻辑节点；不可删除、不可改类型；旧策略打开时自动补上 |
| 顺序 / 选择 / 随机选择 | 无参数，靠子节点顺序与父子关系（随机选择每拍随机顺序） |
| 并行 | 全部成功 / 任一成功 |
| 守卫 | 第 1 个子节点是条件，其余按顺序执行（至少 2 个子节点） |
| 重试 | 重试次数 + 间隔（秒） |
| 超时 / 冷却 / 延迟 | 秒数（延迟是进入子树前等待） |
| 重复直到 | 最多次数（0 = 不限，直到子节点成功） |
| 取反 | 无参数，取反子节点结果 |
| 识别条件 | 直接选识别器图片：单图 / 且 / 或；显示模板预览，可更换，也可在策略节点里「录制」新模板 |
| 动作 | 点击 / 双击 / 长按 / 触点（识别器图片或归一化坐标）、按键、输入文字、滑动、延时 |

- 动作叶子与流程图的「动作」组对齐：`click` / `double_click` / `long_press`（可 `target` 识别器或坐标，长按带 `duration_ms`）、`touch`（`phase` down/move/up + 坐标）、`swipe`、`key`、`text`、`delay`。
- 条件在参数里写成引擎的 `items + mode`（`{"items":[{"key":"detections.金币"}],"mode":"all"}`），
  界面只暴露识别器，用户不接触黑板键；引擎内部每帧把识别结果投影成 `detections./scores.<识别器>`。
- 旧文档里的单键写法（`{key,op,value}`）仍可读；保存前会被校验拦下，提示改成识别器条件。
- **同级顺序 / 优先级**：节点可设「优先级」（-1000..1000，默认 0），同级按数值从大到小稳定排序：
  `顺序 / 选择 / 随机选择` 的全部子节点参与；`守卫` 的条件固定第一位、只排执行体；`并行 / 修饰 / 叶子` 不参与。
  优先级相同时（默认）按文档里的先后顺序，上移/下移仍然可用。
- **新增节点类型**（扩展点）：引擎在 `core/policy/policy_model.py::NODE_SPECS` 登记一个 builder，
  存储层 `policy/policy.py::NODE_TYPES` 同步；前端在 `lib/policy/policy-meta.ts` 登记类型元数据、
  在 `PolicyNodeFields.tsx` 挂字段组件。两端登记表由引擎测试 `tests/policy/test_policy_node_registry.py` 守护一致性。
- 识别器录制复用工作流的采集管线：`RecognizerPicker` 的 `policyNodeId` + `policyRecSlot` →
  `pendingPolicyRec` → 保存模板后 `policyRecResult` 交给面板回填。

## 画布

- 自上而下的树形布局（根在顶部居中，子节点逐层铺开），节点卡 = 图标 + 名称 + 类型 + 一行参数摘要，
  选中橙色描边；参数默认收起，点节点卡右上角箭头可就地展开，右栏「详情」是完整配置。
- 空策略打开就有 Root 入口（卡片标「根」），Root 下面挂一个空选择器；Root 不可删除、不可改类型，
  只能挂 1 个子节点（顶层逻辑），键盘 Delete、右键菜单、详情里的删除都不可用。
- Root 是整棵树的起点：它本身不产生行为，只负责**定期触发 Tick**并把这一拍透传给顶层逻辑；
  间隔内的采集帧直接丢弃（不做识别/决策）。节奏在面板顶部「Tick」下拉配置，写回 `workflow.json`：
  `defaults.tick_every_frames`（>1 = 每 N 个采集帧一拍，最省资源，优先）；否则按 `defaults.tick_ms`
  （默认 200ms；0 = 每个采集帧）。设置对**下一次运行**生效。
- 右键节点：添加子节点（按左栏分组；结构不允许时置灰并给出原因）、复制、粘贴、折叠/展开、删除；
  空白画布右键不出菜单。
- 左栏节点**可直接拖到画布节点卡上**作为它的子节点（不用先选中目标；悬停到叶子/已满节点不亮落点，
  落下会提示原因）；点击仍是加到当前选中节点下。
- 复制/粘贴用编辑器内剪贴板：粘贴为选中节点的子节点，整棵子树重新生成 id；
  键盘 `Ctrl/Cmd+C`、`Ctrl/Cmd+V`、`Delete` 与菜单等价。
- **左右位置就是执行顺序**：同一层谁在左边谁先执行。拖动节点左右挪位置，松手后按画布上的
  左右位置自动重排这一层（不判断"拖到哪个节点上"，不会把节点变成别人的子节点）。
  换父节点只用右侧「详情 → 父节点」下拉。守卫的条件固定在第一个，不能拖到执行体后面；
  这组兄弟设过优先级时，重排后按新顺序写成显式优先级（避免被优先级排序还原）。
- 没有「上移 / 下移」按钮：调整先后就拖动节点到目标左右位置。
- 折叠子树：节点卡显示折叠按钮与折叠后的子节点计数；折叠状态按工作流目录记 localStorage，
  布局随之隐藏整棵子树和连线。
- 节点位置是界面私有记忆（`lib/policy/policy-positions.ts`，按工作流目录存 localStorage），
  拖动期间节流写入、松手立即落盘。
- 「自动排列」在**顶部工具条**（和流程的「自动排版」同一位置），清空当前工作流的摆位并重新按树形排开；面板内不再单独一行动作。
- 画布正下方是可折叠的**运行日志**（和流程画布「运行日志」同一个位置/手感）：开始运行自动展开、
  停止后收起，列出 `policy_started / policy_node_status / policy_stopped` 的时间、节点名、
  状态、耗时与失败原因；只显示当前工作流 + 当前 runId 的事件。
- 运行期间画布节点内控件锁定；自动保存本身不锁编辑。节点卡上仍显示每个节点的运行状态与耗时。
- 右栏底部「黑板」只显示引擎运行态投影的键值（只读），条件仍然直接绑识别器图片。

## 保存

与工作流完全一致：改动先乐观更新画布，然后防抖自动写回 `policy.json`（串行队列，回包不会乱序覆盖新编辑），
没有手动「保存」按钮，**没有本地草稿、不二次存储**。**结构没搭完也实时保存**：引擎存储层收草稿（只拦数据本身损坏），
所以删除/新增不会因为树暂时不合法而丢；点顶部工具条的「运行」（与流程类型同一个 ▶）前会 flush 一次并做
**可运行性校验**（未选识别器 / 动作缺字段 / 组合节点还没子节点会直接报原因，不会跑旧版本）。

保存失败（磁盘不可写 / 引擎拒绝 / 离线）时只在右下角 toast 报出原因（和引擎/会话错误同一个出口，同一条消息会去重、
12 秒后消失），磁盘保持最后一次成功保存的版本；刷新后以磁盘为准（与工作流行为相同）。
当前节点的结构/参数问题在右栏「详情」里显示。

工作流标签之间切换：同工作区直接切；标签来自别的已登记工作区时先切到那个工作区再切工作流；
只有目录真的被删才会关标签并提示「这个工作流已被删除或不存在」。

## 数据模型（与引擎 `policy.py` v1 一致）

```json
{
  "version": 1,
  "name": "战斗策略",
  "meta": {},
  "root": {
    "id": "root",
    "type": "selector",
    "children": [
      { "id": "dodge", "type": "skill", "params": { "action": { "type": "click", "target": "闪避按钮" } } }
    ]
  }
}
```

- 节点字段：`id` / `type` / `label` / `params` / `children` / `claim`，以及可选的 `priority`（整数，默认 0）；
  未知字段引擎直接报错。
- 类型 14 种：`root`（透明入口，只出现在文档顶层、恰好 1 个子节点）/ `sequence` / `selector` /
  `random_selector` / `parallel` / `guard` / `retry` / `timeout` / `cooldown` / `delay` / `until` /
  `inverter` / `compare` / `skill`。
- 结构：`root` 恰好 1 个；组合节点 children ≥ 1（`guard` ≥ 2）；修饰器（retry/timeout/cooldown/delay/until/inverter）恰好 1 个；叶子不能有 children。
- `id` 规则 `[A-Za-z0-9_.:-]{1,64}`；前端生成 `p_` + uuid 片段（与步骤链 `s_` 隔离）。
- 运行快照 `policy.run.status` 的 `nodes` / `policy_node_status` 事件 extra：
  `Record<id, {status: "idle" | "running" | "success" | "failure", ms, totalMs, error}>`；
  前端兼容旧引擎只有字符串 `status` 的返回（此时耗时为 0）。

## 与步骤链的关系

策略树不是步骤链的另一种写法，也不会自动驱动或转换 `flow.steps`；它独立存储、独立编辑。点顶部工具条的「运行」（所有类型统一）会先 flush 自动保存并校验当前树，再由所选设备的会话执行。策略循环运行到显式停止或手动输入接管，与同设备的步骤链/旧状态机及后台 agent 任务互斥；切到别的工作流不会停止引擎。运行期间禁改树；停止入口与工作流绑定，不误停另一工作流。

感知复用当前工作流识别器及现有 YOLO 模型配置。确认命中投影为扁平黑板键 `detections.<label>`、`scores.<label>`、`coords.<label>`；过期命中每拍移除，歧义候选不提供可点击坐标。当前策略感知默认区域搜索（region），不隐式全屏搜索。

## 导航技能动作

动作列表包含 `nav_locate`「定位角色」和 `nav_move_to`「移动到路点」。选择真实已保存地图及地图中的路点，结构化填写小地图 ROI、角色锚点、地图比例、匹配阈值。配置保存在动作字段中，不依赖导航面板的临时状态；新草稿不会生成几何配置或校准结果。

移动动作另需填写摇杆中心/半径、行走参数、方向模式、超时，以及可选的避障边距 `margin`、网格大小 `grid_size`。方向模式必须显式选择：固定朝北表示摇杆上推为地图北；相机相对使用地图中已保存且校验通过的朝向配置。修改地图、路点或配置后，必须重新验证方向并勾选「已验证摇杆方向」。缺字段或越界的草稿不能运行。

定位只对一次实时帧执行无输入检测；移动会重新定位并规划到所选路点，仅到达时成功，超时/取消/停止释放输入。移动仅支持 scrcpy Android 设备。现有运行器在根节点终结后继续下一轮，直到显式停止；导航动作成功不代表整个行为树停止。

## RPC 契约（引擎已实现：`engine/src/gamepilot/rpc/policy.py`）

| 方法              | 参数       | 返回                                                           |
| ----------------- | ---------- | -------------------------------------------------------------- |
| `policy.get`      | `{}`       | `{exists, path, policy}`；没选工作流 → `exists=false, path=""` |
| `policy.save`     | `{policy}` | `{ok, path, policy}`（落盘的规范化文档）；非法 → RPC error     |
| `policy.validate` | `{policy}` | `{ok, errors}`（纯校验，不落盘）                               |
| `policy.run.start` | `{deviceId, workflowRoot}` | 保存的策略开始循环运行 |
| `policy.run.stop` | `{deviceId, workflowRoot, runId?}` | 取消并释放当前策略输入 |
| `policy.run.status` | `{deviceId, workflowRoot}` | `{running, workflowRoot, runId, status, error, blackboard, nodes}` |

前端保存后会采用引擎返回的规范化文档（别名/单位以引擎为准）；读/存失败照实显示错误。

## 文件

| 文件                                            | 说明                                                            |
| ----------------------------------------------- | --------------------------------------------------------------- |
| `PolicyPanel.tsx`                               | 面板壳；动作按钮、运行日志、按当前工作流 root 重挂载           |
| `use-policy-editor.ts`                          | 文档状态、选中、增删改、剪贴板、折叠、自动保存、录制回填        |
| `PolicyCanvas.tsx` / `PolicyNodeCard.tsx`       | 可拖拽树画布（右键菜单/换父/折叠）与节点卡（摘要+运行耗时）     |
| `PolicyContextMenu.tsx` / `policy-context-menu.ts` | 右键菜单渲染与纯逻辑（分组/置灰原因）                       |
| `PolicyPalette.tsx`                             | 左栏 13 种节点（Root 不出现）；选中叶子时加子节点会显示原因      |
| `PolicyNodeFields.tsx`                          | 按类型分发：识别条件 / 动作 / 控制与限制                        |
| `PolicyConditionFields.tsx`                     | 识别器图片条件（单图/且/或，可录制）                            |
| `PolicyActionFields.tsx`                        | 点击（识别器/坐标）、按键、文字、滑动、延时                     |
| `PolicyStructureFields.tsx`                     | 并行模式、重试次数/间隔、超时/冷却/延迟秒数、重复直到次数       |
| `PolicyInspector.tsx`                           | 右栏完整配置 + 节点校验问题 / 恢复默认参数 / 运行耗时 / 状态 / 父节点 / 排序 / 删除 |
| `use-policy-run.ts` / `PolicyRunLog.tsx`        | 运行态轮询、启动/停止与运行日志（节点事件 + 失败原因）         |
| `lib/policy/policy-log.ts`                      | `policy_*` 事件 → 运行日志行（工作流/runId 过滤、节点名）      |

## 验证

```bash
pnpm --filter @gamepilot/desktop exec vitest run src/lib/policy src/features/policy
pnpm --filter @gamepilot/desktop typecheck
pnpm --filter @gamepilot/desktop exec eslint src/features/policy src/lib/policy
```
