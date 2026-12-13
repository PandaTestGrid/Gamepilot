# 策略树（Policy Tree）v1：实现现状与集成边界

> **2026-11-12 节点与编辑能力扩展**：新增 5 种节点 —— `inverter`（取反）、`until`（重复直到成功，
> `max_iterations` 0..10000，0=不限）、`delay`（进入子树前等待 `seconds`）、`random_selector`
> （每拍随机顺序）、`guard`（第 1 个子节点是条件，其余顺序执行，至少 2 个子节点）。节点类型共
> 13 种；左栏按 **控制节点 / 修饰节点 / 叶子节点** 分组。空策略默认带一个**根节点**（选择节点、
> 卡片标「根」，等同流程画布默认的启动器；根不可删除，只能改类型或套模板）。运行快照
> `policy.run.status.nodes` 与 `policy_node_status` 事件 extra 增加
> `{status, ms, totalMs, error}`（`ms` 为本节点最近一拍 tick 耗时，含子树；`error` 是 tick 抛出的
> 异常文本，成功 tick 清空）。前端同版落地：右键菜单（加子节点/复制/粘贴/折叠/删除）、
> 编辑器内剪贴板与子树克隆、拖拽换父（节点中心进入目标卡才生效）、折叠子树、节点卡参数摘要、
> 详情面板校验提示与「恢复默认参数」、运行日志（`policy_*` 事件：节点状态/耗时/失败原因）、
> 错误统一走右下角 toast、布局与运行态解耦的大树性能优化。类型/字段以 `core/policy_model.py`、
> `policy.py` 与 `docs/rpc.md` §`policy.*` 为准。
>
> **2026-11-10 界面已重做**：策略树不再暴露黑板键与「参数 JSON」。识别条件直接绑定识别器图片
> （单图/且/或，节点内可录制），动作直接配置点击/按键/文字/滑动/延时，画布节点可拖拽并记忆摆位。
> 当前 UI 与文件说明见 `apps/desktop/src/features/policy/README.md`；本文 §5、§6 中「参数 JSON /
> 只读画布 / 用户接触黑板键」的描述是旧版快照，阅读时以本节和该 README 为准。
>
> 版本 v1 · 日期 2026-11-09 · 更新 2026-11-10：**运行接线已落地**（`policy.run.start/stop/status`
> → 会话帧循环 tick → 独立可取消 worker 执行设备动作 → `engine.event` 运行态事件）。
> 仍保留「未做」：真实并行输入、claim 真仲裁（当前是串行闸门 + 发输入前预检）。
> 依据：逐条读代码 + 实跑测试（§9/§11），行号见 §10。
> 相关：`docs/archive/recording-execution-flow.md`（2026-10-12 移除的 behavior_flow v2，**不复用、不迁移**）、`docs/rpc.md` §`policy.*` / §`policy.run.*`、`docs/DESIGN.md`（**尚无策略树章节**）。

---

## 0. 结论先行

1. 第一版是**独立模块**，不是给状态机/步骤链加节点：`core/policy_engine.py` 只做决策，不碰设备、不 import `state_machine.py` / `flow_engine.py`；技能叶子靠注入的 `SkillExecutor` 执行。
2. 文件是**当前工作流目录下的独立 `policy.json`**，与工作流清单 `workflow.json` 平级、互不影响（行为树工作流没有 `graph.json`；有测试守住"save 不碰 graph"）。
3. 已经能用的（分层看）：确定性 tick 内核（Sequence / ReactiveSelector / Parallel / Timeout / Retry / Cooldown / Compare / Skill，含 halt 传播、资源 claim、状态快照）、文档校验与原子写盘、`policy.get/save/validate`、前端三栏编辑面板与只读树画布，以及当前工作流主编辑区的「策略」页签和底部抽屉快捷入口。两个入口编辑同一份当前工作流 `policy.json`。**2026-11-10 起**还接上了运行时：`policy.run.start/stop/status`、会话帧循环每拍 tick、worker 执行设备动作、运行态事件与扁平 `nodes` 快照（§11）。
4. **仍未做的（最重要）**：策略**不读取游戏内部变量**（黑板值靠截图帧经模板/OCR/YOLO 投影）；`claim` 冲突只在发输入前做账本预检，没有接到 `TouchOwner`/设备输入锁（因此本次用**串行闸门**明确限制并行输入，不假装能并发）；`parallel` 里的多个动作叶子仍会排队执行；前端真实窗口的节点高亮手工验证尚未执行。
5. 因此本文继续区分「已实现 / 未接线」，不把计划写成能力。

---

## 1. 三块实现与它们之间的缝

| 层 | 代码 | 已实现 | 缝 |
|---|---|---|---|
| 运行内核 | `engine/src/gamepilot/core/policy_engine.py`、`policy_model.py` | tick 语义、halt、claim、快照、JSON→节点树 | 只有测试在调用，**无运行时接线**；参数只认 `seconds`/`retries`/`cooldown` |
| 文档 + 磁盘 + RPC | `engine/src/gamepilot/policy.py`、`policy_store.py`、`rpc/policy.py` | v1 文档校验、原子写、`policy.get/save/validate` | 文档形状是**嵌套 `root`**；装饰器**双单位**（ms/秒都收） |
| 前端 | `apps/desktop/src/lib/policy/*`、`features/policy/*` | 嵌套 root 模型、自动布局画布、参数 JSON 编辑、底部抽屉入口、运行态占位 | 运行态事件仍未由生产策略 runner 发出；真实设备输入未接入 |

一句话：**引擎写的是"树"，前端写的是"节点表"，中间没有转换器**（§6 有实测报错）。

---

## 2. 运行内核（已实现，有单测）

### 2.1 节点集

| 类型 | 行为 | 参数（`params`） |
|---|---|---|
| `sequence` | 依次执行；失败即失败；默认带记忆（`memory=true`，RUNNING 的子节点下一拍继续） | `memory`（bool） |
| `selector` | **每拍从第一个子节点重评估**：高优先级分支抢占低优先级，未选中的兄弟被 halt | 无 |
| `parallel` | `mode="all"`：全成功才成功，任一失败即收回其它分支；`mode="any"`：首个成功即成功 | `mode`：`all` \| `any` |
| `timeout` | 从第一次 tick 起计时，超预算 halt 子树并失败 | `seconds`（秒，>0） |
| `retry` | 失败后重试，`retries`=首次之外次数，可配冷却 | `retries`（≥0）、`cooldown`（秒，≥0） |
| `cooldown` | 子树结束后到下一轮强制等待 | `seconds`（秒，>0） |
| `compare` | 条件叶子：比较黑板值 | `key`、`op`、`value`；`op ∈ eq/ne/lt/le/gt/ge/contains/exists` |
| `skill` | 动作叶子：把 `action` 交给 `SkillExecutor.run(action, world)` | `action`（非空对象，必填）、`name`（可选） |

另有代码侧条件叶子 `Check(predicate)`（不进 JSON，供测试/宿主内嵌用）。

### 2.2 语义要点（这版真正的约定）

- **一拍一 tick**：`PolicyRunner.tick()` 返回根节点结果；返回 RUNNING 的节点保留游标，下一拍从原处继续。
- **终态后复位**：根节点返回 SUCCESS/FAILURE 后，**下一次** tick 前先 `halt()` 整棵树（`_pending_reset`），所以快照里能留住"刚结束那一拍"的结果。
- **halt 传播**：`Sequence` 在子失败或非记忆重评估时收掉后续兄弟；`selector` 收掉未选中的分支；`parallel` 达阈值时 halt 仍 RUNNING 的分支。`halt()` 递归复位整棵子树（游标/计时器/结果一起清）。
- **资源声明（最小仲裁接口）**：节点可带 `claim: ["input.pointer", ...]`；同一拍里两个 RUNNING 节点抢同一个 key 会抛 `ClaimConflictError`。**这只是账本，不是设备输入锁本身**：运行器只记录"谁在拍内占用了 key"，不负责真的去抢触点/按键。
- **异常不留半状态**：tick 抛异常时整树 halt + 释放全部 claim，再把异常抛给调用方。
- **快照**：`{status, frame, blackboard, claims, root:{id,type,status,ticks,children[...]}}` —— 断点/可视化要的东西都在，但**还没有事件流**（前端拿不到它）。

### 2.3 这版明确不做

不碰设备、不发输入、不持久化黑板、不做黑板作用域/子树复用、不做线程或定时器、不做与 `graph.json` 的互转、没有 Service 节点、没有每拍重评估的 Parallel 阈值抖动控制。

---

## 3. `policy.json`（存储格式，已实现）

### 3.1 文档形状

```json
{
  "version": 1,
  "name": "战斗策略",
  "root": {
    "id": "root",
    "type": "selector",
    "claim": ["input.pointer"],
    "children": [
      {"id": "dodge", "type": "skill", "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}}},
      {"id": "attack", "type": "sequence", "children": []}
    ]
  },
  "meta": {}
}
```

- 文件位置：`<工作流目录>/policy.json`（与清单 `workflow.json` 平级；行为树工作流没有 `graph.json`）。没选工作流是**一等状态**：`policy_path("")` 返回空串，RPC 返回 `exists=false, path=""`，不伪造路径。
- `version` 只接受 `1`；`meta` 原样保留；未知顶层字段报错。
- 也接受**裸节点树**（顶层就是 `type`/`id`/`children`，即运行时 `build_policy` 的输入形状）：保存时自动包成 `{version:1, root}` 文档。

### 3.2 节点字段与限制

节点允许字段：`id`、`type`、`label`、`params`、`children`、`claim`。

- `id`：1..64 位，`[A-Za-z0-9_.:-]`，**同一份策略内唯一**。
- `type`：`sequence` / `selector` / `parallel` / `retry` / `timeout` / `cooldown` / `compare` / `skill`；旧写法 `condition` 规范化为 `compare`。
- 结构：组合节点 `children` 至少 1 个；装饰器**恰好 1 个**；叶子**不能有 children**。
- 上限：嵌套 ≤ 64 层、节点 ≤ 2000 个、`label` ≤ 200 字、`name` ≤ 120 字、毫秒参数 ≤ 600000、`max_retries` ≤ 100。

### 3.3 装饰器参数：双单位，落盘不改写

| 类型 | 接受的写法（二选一，**不跨单位转换**） |
|---|---|
| `retry` | `max_retries` 或 `retries`（整数 0..100，**不能同时写**）、`retry_interval_ms`（≥0）、`cooldown`（秒，≥0） |
| `timeout` | `timeout_ms`（整数 >0）**或** `seconds`（秒 >0） |
| `cooldown` | `cooldown_ms`（整数 ≥0）**或** `seconds`（秒 ≥0） |

camelCase 别名（`maxRetries`/`timeoutMs`/`cooldownMs`/`retryIntervalMs`）落盘统一成 snake_case；同一参数写两种形式（含别名）报错。缺省值（如 retry 默认次数）属于运行时语义，**存储层不回写文件**。

### 3.4 校验与写盘

- 保存前校验 + **读取时也校验**：手改坏的文件明确报错，不当空策略。
- 原子写：同目录临时文件 + `os.replace`（中途崩溃不留半截 JSON）。
- 磁盘上已有文件但读不回来时**拒绝覆盖**（坏数据也是用户数据）。
- 目录不存在不自动创建（与 `Project.ensure` 边界一致）。

---

## 4. RPC 契约（已实现）

| 方法 | 参数 | 返回 |
|---|---|---|
| `policy.get` | `{}` 或 `{deviceId}`（已连接） | `{exists, path, policy}`；没选工作流 → `exists=false, path="", policy=null` |
| `policy.save` | `{policy}` | `{ok, path, policy}`（落盘的**规范化**文档）；校验失败 → JSON-RPC error，旧文件原样保留 |
| `policy.validate` | `{policy}` | `{ok, errors}`，纯校验不落盘 |

- **策略树属于工作流，不属于设备**：`deviceId` 只用来选"那台设备当前打开的工作流目录"，与 `graph.*` 口径一致。
- 契约三处：`protocol.py`（`METHOD_POLICY_*`）→ `docs/rpc.md` §`policy.get/save/validate` → 前端调用 `apps/desktop/src/lib/policy/policy-rpc.ts`。
- 注意前端 RPC 的实际入口是 **`lib/rpc/index.ts` + 各域文件**（`lib/rpc.ts` 只是 `export *` 门面）；`policy-rpc.ts` 放在 `lib/policy/` 下、**没有**并入 `lib/rpc/` 域 barrel。
- 违反硬约束的一条现状：`lib/engine-methods.ts` 的 `REQUIRED_ENGINE_METHODS` **没有登记 `policy.*`**，所以连到旧引擎时不会提示"引擎太旧"，只会弹出具体调用失败。
- 前端 `policy-rpc.ts` 已使用引擎实际返回的 `{exists, path, policy}`；保存后采用引擎规范化文档回包。策略 UI README 也已同步当前 RPC 与嵌套 root schema。

---

## 5. 前端（已实现并挂载编辑入口）

### 5.1 数据模型（已与引擎对齐）

前端读写与引擎一致的嵌套文档：`{version, name?, meta?, root:{id,type,label,params,children,claim}}`。

- 引擎返回的规范化文档会被前端重新解析，保存→读回保持同形。
- 节点字段与参数规则镜像引擎存储校验；前端只做编辑器级校验，最终以引擎校验为准。
- 节点 id 由前端生成：`p_` + uuid 片段（与步骤链的 `s_` 前缀隔离）。

### 5.2 交互

- 面板 `PolicyPanel`：左栏节点目录（组合 / 条件 / 修饰 / 叶子）· 中间只读树画布 · 右栏节点详情；顶部「重新加载 / 保存」（有未保存修改时禁用重新加载）。
- 画布复用 `@xyflow/react`，但**拖拽关闭**：位置由"缩进树"自动布局算出，不落盘（避免人工摆位与自动布局两套坐标）。
- 参数编辑是 **JSON textarea**（参数语义归引擎/Skill，前端不发明表单字段）；非法 JSON 就地报错、不写回。
- 加载/保存失败**照实显示引擎错误**，不伪造本地成功。
- 已挂载到当前工作流主编辑区的「策略」页签；全局底部抽屉仍提供同一面板的快捷入口。与当前工作流 root 绑定，切换工作流会重新读取对应的 policy.json。真实窗口手工验证尚未执行。

### 5.3 运行态（占位）

`policy-runtime.ts` 把现有 trace 事件按 `event.node` 映射成 `idle/running/success/failed`，只保留最新一条。当前面板入口与编辑态已接通，但生产会话尚未运行 `PolicyRunner`，因此真实策略节点事件仍不会产生；等策略 runner 接入会话并用自己的节点 id 发同样事件，画布即可点亮。

---

## 6. 当前边界（第一版已接通的部分与未接线的部分）

| # | 边界 | 当前状态 | 影响 |
|---|---|---|---|
| 1 | 编辑与存储 | 前端嵌套 `root` 文档与引擎 schema 已对齐；保存后采用引擎规范化回包 | 编辑、保存、重载链路可用 |
| 2 | 参数词表 | 前端默认使用 `seconds` / `retries` / `action`；存储层支持兼容别名并规范化 | 不再出现“能存不能跑”的默认参数 |
| 3 | 运行时消费策略 | **已接线**：`policy.run.start/stop/status` → `sessions/policy_runtime.py` 在设备帧循环里每拍 tick → `SkillExecutor` 把动作交给 worker 发真实输入 | 策略可以驱动真实设备 |
| 4 | 运行态 | 已按策略节点 id 发 `policy_node_status`（`extra.runId`），`status` 返回扁平 `nodes`；前端轮询/点亮已接 | 前端画布可看到真实节点状态 |
| 5 | 输入 claim | 仍是账本 + **发输入前预检**，不是 `TouchOwner`/设备输入锁；靠串行闸门保证同一时刻只有一个动作 | 不声称支持并行抢占；`parallel` 动作叶子排队 |
| 6 | 旧引擎提示 | `policy.*` 已登记进 `REQUIRED_ENGINE_METHODS` | 旧引擎可在握手能力检查中提示缺失 |
| 7 | 文档登记 | 本文已记录实现边界；`docs/DESIGN.md` / `docs/CONVENTIONS.md` 尚未加入专门章节 | 后续需补正式架构目录 |

---

## 7. 兼容与迁移

- **与旧工作流完全并行**：主编辑器中的步骤链仍由 `graph.json` 的 `flow.steps` 表达；策略树另存为当前工作流的 `policy.json`，不改 `graph.json` 语义，不改 state_machine / flow_engine。两者并存、互不转换、互不影响（`save_does_not_touch_graph_json`）。
- **不动被移除的 v2**：`behavior_flow`（graph.json v2 + 行为树）2026-10-12 已归档删除，本版**没有**复活它，也不从它迁移数据；没有代码可复用。
- `PROTOCOL_VERSION` 保持 `2`（新增 RPC 方法属兼容变更，不需要升版本）。
- **没有迁移动作**：旧工作流不会自动生成 `policy.json`；"没有 policy.json"是正常状态（读返回 `None`），与"文件坏了"（抛错）明确区分。
- 未来若要统一形状，属于**破坏性**变更，需要 `POLICY_VERSION` 递增 + 写入迁移说明（本版未做）。

---

## 8. 后续：3D 边走边打路线（**计划，全部未实现**）

按依赖顺序，前两步不通后面都是空谈：

1. **把内核接成真运行时**：会话里持有 `PolicyRunner`，按现有节奏（10–30Hz，注意 `state_machine.py` 的注释写的是 5–10fps）逐拍 `tick()`；实现 `SkillExecutor`，把 `skill` 叶子的 `action` 转给现有动作执行层。
2. **把 `claim` 接到真实输入所有权**：claim key → `touch_scheduler` 的 `TouchOwner` / 设备输入锁；节点被 halt / 树返回终态时映射到 `cancel_owner()`，做到“抢占必收手”（现有调度器只允许显式 up 或 cancel 才释放所有权，天然安全）。
3. **补实时决策需要、本版还没有的东西**：每拍感知采样（等价 Service 节点，带 interval 与降频，别把识别塞进每拍）、`parallel` 的成功/失败阈值（现在只有 all/any）、黑板作用域与子树复用。
4. **可视化与调试**：引擎按策略节点 id 发运行态事件（复用现有事件通道），画布点亮；断点/单步落到节点粒度（现有断点是步骤粒度）。

风险（写在这里避免以后重复踩）：单设备只有一条串行输入通道，`parallel` 里的两个"动作叶子"实际仍会排队，除非一个走"持续按住"、一个走"一次性输入"；识别延迟会吃掉 tick 预算，所以"每拍重评估"只适合便宜的条件（黑板/缓存值），贵感知必须降频。

---

## 9. 验证记录（本次，2026-11-09）

- 引擎：`uv run pytest tests/test_policy_engine.py tests/test_policy_rpc.py tests/test_policy_storage.py -q` → **120 个用例全绿，退出码 0**。
- 前端：策略相关测试与挂载测试通过（`vitest run src/features/policy src/lib/policy` → **26 个用例通过**）；`BottomDock` 相关测试通过。
- 前端 `typecheck`、策略改动范围 ESLint 与 Prettier 已通过。
- 已实测前端嵌套文档经过引擎 `policy_errors` / `normalize_policy` / `build_policy` 均通过；保存回包与前端序列化形状一致。
- **未做**：真实设备策略 tick、真实 SkillExecutor 输入适配、UI 手工验证、全量构建；全量测试中的既有失败不归因于本策略增量。

---

## 10. 证据索引（file:line）

引擎运行内核

- `engine/src/gamepilot/core/policy_engine.py:24-29` Status；`:32-47` 错误类型（含 `ClaimConflictError`）；`:51` `COMPARE_OPS`；`:54-57` `SkillExecutor`；`:60-73` `World`；`:76-115` `Node`（`halt` 递归复位）；`:138-177` `Sequence`（`_halt_after`）；`:180-199` `ReactiveSelector`（`_halt_others`）；`:202-247` `Parallel`（`_halt_running`）；`:250-275` `Timeout`；`:278-324` `Retry`；`:327-354` `Cooldown`；`:357-380` `Skill`；`:396-439` `Compare`；`:442-467` `ClaimLedger`；`:476-536` `PolicyRunner`（`_pending_reset`、`_sync_claims`）；`:538-545` `snapshot`
- `engine/src/gamepilot/core/policy_model.py:46-55` `POLICY_TYPES`；`:61-69` `build_policy`/`validate_policy`；`:88-93` 组合/装饰/叶子的 children 规则；`:98-124` 参数解析（`seconds`/`retries`/`cooldown`/`action`/`key`）

存储与 RPC

- `engine/src/gamepilot/policy.py:70-72` 文件名与版本；`:75-89` 类型表与 `condition→compare`；`:92-102` 允许字段与上限；`:121-133` `policy_errors`/`normalize_policy`；`:152-157` 裸节点树包成文档；`:192-270` 节点校验；`:289-323` 装饰器参数双单位
- `engine/src/gamepilot/policy_store.py:28-32` 路径（空工作流返回空串）；`:39-58` 读取+校验；`:61-77` 原子保存与"拒绝覆盖坏文件"；`:80-99` 临时文件 + `os.replace`
- `engine/src/gamepilot/rpc/policy.py:23-31` `deviceId` 口径；`:33-64` 三个方法
- `engine/src/gamepilot/protocol.py:109-112` `METHOD_POLICY_GET/SAVE/VALIDATE`；`:13` `PROTOCOL_VERSION = 2`
- `docs/rpc.md:291-335` 人读契约（含文档示例与限制）

前端

- `apps/desktop/src/lib/policy/types.ts` 嵌套 root 节点/文档/状态类型
- `apps/desktop/src/lib/policy/policy-model.ts` 解析、序列化、增删改与嵌套树校验
- `apps/desktop/src/lib/policy/policy-meta.ts` 引擎支持的 8 类节点与默认参数；前端生成 `p_` 前缀 id
- `apps/desktop/src/lib/policy/policy-rpc.ts` 三个 RPC 包装（`exists/path/policy` 与引擎一致）
- `apps/desktop/src/lib/policy/policy-runtime.ts` 运行态事件映射占位
- `apps/desktop/src/lib/policy/policy-layout.ts` 自动缩进布局、禁止拖拽
- `apps/desktop/src/features/policy/PolicyPanel.tsx` 面板骨架；Inspector/Params/Canvas/RunStatus 与状态编排
- `apps/desktop/src/features/graph/GraphTabs.tsx`、`GraphPane.tsx` 主编辑区「工作流 / 策略」页签；`features/debug/tabs.ts`、`layout/BottomDock.tsx` 底部抽屉快捷入口
- `apps/desktop/src/lib/engine-methods.ts` `REQUIRED_ENGINE_METHODS` 已登记 `policy.*`
- `apps/desktop/src/lib/rpc/index.ts` 仍保持通用 RPC facade；策略域包装位于 `lib/policy`

---

## 11. 运行接线（2026-11-10 落地）

| 关注点 | 实现 | 说明 |
|---|---|---|
| 会话运行态 | `engine/src/gamepilot/sessions/policy_runtime.py` | 持 `PolicyRunner`；`start/stop/status/tick`；与 `runners` 双向互斥；root 终态下一拍自动复位继续 |
| 帧循环接入 | `engine/src/gamepilot/sessions/execution.py`（`_execute_frame`） | 每帧一拍：识别 → 投影 → `runner.tick()`；不推进已消费过的帧 |
| 设备动作 | `engine/src/gamepilot/core/policy_execution.py` | **独立可取消 worker**：tick 只 poll；一次只发一个动作（串行闸门）；旧动作没结束不发新输入；`close()` 取消并 join |
| 感知投影 | 同上 `project_detections` | 只投影 confirmed 命中；键 `detections./scores./coords.<label>`；歧义命中只投 `detections/scores/ambiguous.<label>` 不投 coords；每拍清旧键；搜索范围沿用默认 `region`（无逐步骤 full 覆盖） |
| claim 预检 | runtime `_validate_claims` + `_claim_guard`（按节点当前 status） | **发输入前**校验；claim 只允许写在 `skill` 叶子上，并行分支同 key 在 start 被拒（不依赖 tick 后账本，避免同拍假冲突） |
| 事件 | `policy_started` / `policy_node_status(node, extra.status+runId)` / `policy_stopped(extra.runId[,error])` | 走 `engine.event`，带 `deviceId`/`workflowRoot`/`seq`/`ts`；seq 取 `TraceBuffer.next_seq()` 会话级序列，跨 run 不重置 |
| RPC | `policy.run.start/stop/status`（`rpc/policy.py`、`protocol.py`、`rpc/stdio.py` 控制池） | `deviceId` 必填；`workflowRoot`/`runId` 可选；stop 先做命令代际检查再 signal，按 root/runId 精确停 |
| 取消安全 | `Skill._reset` → `executor.cancel(nodeId)`；`request_stop` 同时通知 executor；`stop` 先 signal 再抢锁 | halt/selector 抢占能停动作；手势 UP 在 `action_exec` 的 finally 里；收尾 join 超时 → `status=error` + 禁止重启（`gateBlocked`） |
| 手动输入 | 手动接管（按住屏幕/摇杆/实时输入）→ **直接停止策略**并发 `policy_stopped` 原因 | 不保留"暂停再续跑"，避免迟到的 coords/动作；策略运行中拒绝手动单步 |
| 限制 | 单设备单输入通道 | `parallel` 里的动作叶子串行；不做真实并行抢占；`agent.run` 与策略双向互斥 |

实测：`engine/tests/test_policy_run.py`（生命周期/互斥/停止/异常/投影/坐标/事件/RPC）。

