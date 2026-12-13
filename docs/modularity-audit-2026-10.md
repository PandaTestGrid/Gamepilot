# GamePilot 模块化审查（2026-10-26）

- 审查对象：`git 816472d`（release 0.1.0）工作树，审查时 `git status` 干净
- 方法：三路并行深审（引擎 / 前端 / 重复与复用）+ Lead 独立复跑 CI 门禁
- 详细证据报告（file:line 级，gitignored）：`.trash/audit/engine.md`（575 行）、`.trash/audit/frontend.md`（946 行）、`.trash/audit/reuse.md`（457 行）
- 与上一轮的关系：`docs/refactor.md`（2026-10-19）已经给过拆分建议，本次复核「哪些做了、哪些没动、哪些又长回去了」，并先回答「现在拆安不安全」

---

## 0. 结论（TL;DR）

**总评 7/10：架构设计在个人项目里属偏上水平，但约束只写在文档里，执行已经脱轨。**

做得对的：依赖方向有明确文档、RPC 契约有 7 条测试守、`sessions/` 是「门面 + 组合服务 + 护栏测试」的样板、重复率客观很低（生产代码 0.9%）、大部分文件很小（引擎 71 个文件里 51 个 <400 行；前端 186 个生产文件里 168 个 <400 行）。

三个必须接受的判断：

1. **别把「去重」当主线**：jscpd 实测生产代码重复率 engine 0.95% / desktop 0.91%，真重复集中在 5 个模块，加起来净减约 350~430 行。大文件问题不是「抄得多」，是「一个文件装了太多职责」。
2. **真正的问题只有 3 个文件和 2 条没落地的规则**：`rpc/session.py`（60/76 个 handler）、`core/flow_engine.py`（2052 行、多职责）、`features/device/ScreenPane.tsx`（2097 行）是主战场；R1（core→devices）与 R6（features 互相 import）都是文档写了、机器没拦。
3. **拆分前必须先恢复安全网**：当前 checkout 上 CI 的三条流水线**除 prettier 外全部有红项**（前端 24 个测试失败、引擎 1 个失败、eslint 4 个 error、mypy 62 个 error、ruff 3 + 11 个格式问题、clippy 1 个 error）。此时动结构，回归网不可信。

一句话优先级：**修门禁 → 修 R1 + 落地 lint 规则 → 拆 `rpc/session.py` → 抽 5 个小重复 → 拆 `ScreenPane` 与 stores → 再谈 `flow_engine`。**

---

## 1. 量化基线

### 1.1 规模（物理行 / 非空行）

| 模块 | 文件数 | 物理行 | 非空行 | >600 行文件 |
|---|---:|---:|---:|---:|
| `engine/src` | 71 | 24 865 | 21 776 | 15 |
| `engine/tests` | 76 | 19 280 | 15 686 | — |
| `apps/desktop/src` | 308（生产 184） | 58 351 | 53 880（生产 35 952） | 12（不含测试） |
| `apps/desktop/src-tauri/src` | 4 | 1 073 | 984 | 1 |
| `site/`（独立营销站，不在 workspace） | 73 | — | 18 818 | — |

测试：引擎收集 **1 165** 个用例（76 文件）；前端 **963** 个用例 / 122 文件。前端测试/实现行数比：features 46%、stores 88%、lib 26%。

### 1.2 文件规模分桶（物理行，不含测试）

| 区域 | ≥1500 | 1000-1499 | 800-999 | 600-799 | 400-599 | <400 |
|---|---:|---:|---:|---:|---:|---:|
| engine/src（71） | 3 | 1 | 2 | 9 | 5 | 51 |
| desktop/src（186） | 3 | 4 | 3 | 2 | 6 | 168 |

**结论：分布是健康的「长尾」**——绝大多数文件 <400 行，问题高度集中在十几个文件。这也意味着不需要全仓重构，只需要动清单上的文件。

### 1.3 最大的 15 个源文件（物理行）

| 行数 | 文件 | 判定（详见 §3） |
|---:|---|---|
| 2097 | `features/device/ScreenPane.tsx` | 多职责（面板总装） |
| 2052 | `engine/.../core/flow_engine.py` | 多职责（解释器 + 执行 + 调度） |
| 1814 | `lib/pinyin-lite.ts` | **数据表**，不拆 |
| 1751 | `engine/.../devices/windows.py` | 多职责（FFI + 抓图 + 输入） |
| 1731 | `engine/.../devices/ios.py` | 多职责（隧道 + HID + 控制器） |
| 1633 | `stores/session.store.ts` | 多职责（传输层 + 通知分发） |
| 1411 | `features/device/YoloRecognizerDialog.tsx` | 偏大但已拆子件，可暂缓 |
| 1281 | `engine/.../rpc/session.py` | **多职责（最该拆）** |
| 1216 | `stores/graph.store.ts` | 多职责（图 + 保存队列 + 撤销） |
| 1179 | `lib/rpc.ts` | 薄封装堆叠，按域拆 |
| 1038 | `features/graph/flow/flow-edge-model.ts` | 待定（数据模型 + 派生） |
| 957 | `features/library/WorkspacePanel.tsx` | 偏大（列表 + 操作） |
| 929 | `stores/ui.store.ts` | 多职责（UI 状态 + DOM 测量） |
| 900 | `features/graph/flow/FlowCanvas.tsx` | 偏大（画布 + 交互） |
| 887 | `engine/.../devices/android.py` | 两职责（发现 + 控制器） |

---

## 2. 分层与依赖方向：设计 vs 现实

`docs/CONVENTIONS.md` §1 的规则本身写得很好。逐条核对结果：

| 规则 | 状态 | 证据 | 建议 |
|---|---|---|---|
| R1 `core/` 不得 import `devices/` | **违反 3 处** | `core/actions.py:25`（`ACTION_KEYS`）、`core/flow_engine.py:16`、`core/state_machine.py:20`（`Controller`），且是真实用途（构造参数/调用），不是死 import | 把 `Controller` ABC + `*_KEYS` 常量迁到 `core/ports.py`，`devices/base.py` re-export；约 0.5 天，改动面小 |
| R2 `devices/` 只能 import `core/` | 干净 | 5 处 `core.bezier_trajectory`，方向正确 | 保持 |
| R3 组件只能经 `lib/rpc.ts` 碰引擎 | 基本达标（轻微） | 设备/进程调用全部走 rpc.ts；仅 `App.tsx:237`、`layout/StartupApp.tsx:49`、`lib/windows.ts`、updater 直接 `invoke` 窗口/更新命令 | 把窗口类命令收进 `lib/windows.ts` 并允许首屏例外，写进规范 |
| R6 features 不得互相 import 内部文件 | **未落地** | 实测 **25 处**跨 feature import（debug→events、device→recognizers/graph、graph→recognizers/library、library→graph、recognizers→device…）；`eslint.config.js` 只有 35 行、**没有** `no-restricted-imports` | 先加 `no-restricted-imports`（warn→error），把 6 个纯模块提到 `lib/`、Run 三件移到 `layout/`；约 2 天 |
| R7 一个面板一个文件 | 形式达标、事实失守 | `ScreenPane.tsx` 2097 行 = 壳 + 空态 + 单画面 + 网格 + 瓦片 + 素材区 | 见 §3 |
| §11.3 RPC 实现分域、勿堆 `session.py` | **违反** | `rpc/session.py` 1281 行、**60/76** 个 handler；分域模块只落了 `devices.py`(1) 与 `workflows.py`(10) | 见 §3 拆分方案 |
| 规则机器化（ruff TID / ESLint） | **未落地** | `pyproject.toml` 的 ruff select 无 `TID`；`eslint.config.js` 无 `no-restricted-imports`、无 boundaries 插件 | 两条规则各 10 行配置，成本极低，收益最大 |

另外三处分层异味（前端报告实测）：

1. **store 静态环**：`ui.store.ts:16` ↔ `session.store.ts:19`；另有 2 处靠动态 import 遮环（`session.store.ts:1496`、`graph.store.ts:1116`）——环没消失，只是被藏起来。
2. **store 在写业务副作用**：`session.store.ts:333-540`（拉帧 / 解码探针 / 推流策略 / 重连）、`graph.store.ts:1109-1216`（保存队列 + 脏标记 + 撤销栈）、`ui.store.ts:594-602`（在 store 里量 DOM），`session.store.ts:584-966` 是 383 行通知分发器。
3. **`lib/` 反向依赖 `stores/` 与 `features/`**：`jump-to-run.ts`、`useRunBusy.ts`、`useRunControl.ts`、`use-dismiss-capture.ts`、`useLiveWorkflow.ts`、`recognizer-usage.ts`。`lib/log-bus.ts` 的设计意图（避免 lib→store）只在个别文件上兑现。

引擎侧 import 环（Python 静态扫描）：`sessions/device.py` ⇄ 7 个服务模块（`input/editing/recordings/execution/materials/history/capture/yolo`）、`devices/android.py` ⇄ `env_report.py`、`rpc/stdio.py` ⇄ `rpc/__init__.py`。多为类型/门面引用，可运行但与「单向依赖」的表述不符，建议用 `TYPE_CHECKING` / Protocol 收口。

---

## 3. 大文件：该拆什么、怎么拆、什么不该拆

判定口径沿用仓库已有的先例：`engine/tests/test_session_modules.py:335-341` 的「膨胀护栏」（门面 <100、`DeviceSession` <850、每个服务 <600 物理行）。本次以 **600 物理行**为「该评估拆分」的内部基准。

### 3.1 该拆（按优先级）

| # | 文件 | 行数 | 混杂的职责 | 方案 | 工作量 | 风险 |
|---:|---|---:|---|---|---|---|
| 1 | `engine/.../rpc/session.py` | 1281 | `SessionManager`（会话/项目/工作流编排）+ 60 个 handler（device/recording/graph/recognizer/run/ocr/yolo 七域）+ 若干域逻辑（识别器 enabled 同步、YOLO 安装线程、workspace 恢复） | 拆 5 个域模块：`rpc/recording.py`(6)、`rpc/graph.py`(9)、`rpc/recognizer.py`(13)、`rpc/run.py`(8)、`rpc/inference.py`(11)；`session.py` 留 manager + 注册，降到 ~580 行 | 2-3 天 | 低：`test_contract.py:89` 自动守 handler 集合，测试几乎不用改 |
| 2 | `features/device/ScreenPane.tsx` | 2097 | 壳(102-337) + 空态(391-443) + 单画面(477-894) + 网格(1262-1410) + 瓦片(1419-1552) + 素材区(1584-2097) | 6 步：叶子 overlay → 删重复 effect/修跨窗口日志状态 → `MaterialArea` → `ScreenGrid`/`GridTile` → `SingleScreen` → 壳 ≤150 行；目标 `features/device/screen/*` | 3-4 天 | 中：6 个测试文件/1928 行/102 用例，**testid 是硬约束** |
| 3 | `engine/.../core/flow_engine.py` | 2052 | 解释器（`_advance` 330 行）+ 动作执行 + 等待/延时状态机 + 触控调度 + 并行编排 + 证据/trace | 先抽 `core/action_exec.py`（与 `bezier_trajectory.py:430-662` 一起）、`core/action_target.py`；再按「等待状态机」「触控调度」分文件；最后才动 `_advance` | 3-5 天 | 高：行为敏感、测试大量碰私有成员（`engine._` 36 处） |
| 4 | `engine/.../devices/windows.py` | 1751 | Win32 FFI + 窗口枚举 + BitBlt/PrintWindow/WGC 三抓图后端 + SendInput/SendMessage 双输入通道 + 控制器 | 拆 `devices/win32_api.py`（ctypes 结构 + API）、`devices/win32_capture.py`（三后端 + `_WgcGrabber`）；控制器留 `windows.py` | 2-3 天 | 中：仅 Windows 可测，跨平台 CI 只跑逻辑测试 |
| 5 | `engine/.../devices/ios.py` | 1731 | 隧道全局状态（`TunnelSession`）+ HID（`HidBridge`）+ 发现/选设备 + QuickTime 兜底 + 控制器 | 低风险版：只拆发现/方向码；高收益版：拆 `ios_tunnel.py` + `ios_hid.py` | 2-4 天 | **高**（全局状态 + 并发），建议放后面 |
| 6 | `stores/session.store.ts` | 1633 | 引擎传输层（拉帧/推流/重连）+ 383 行通知分发 + 运行控制 + 识别器 CRUD | `stores/session/{frame-poller,engine-events,transport,run-control}.ts`；与 `graph.store.ts`（保存队列/撤销/位置）一起按 slice 拆 | 4-6 天 | 中：9 个 `session.*` 测试可守 |
| 7 | `lib/rpc.ts` | 1179 | 65 个薄封装 + 类型 + 传输 | 按 RPC 域拆 `lib/rpc/{device,workflow,graph,recognizer,run,workspace}.ts` | 1-2 天 | 低，**但必须先改** `engine/tests/test_contract.py:29`（`FRONTEND_RPC` 写死单文件、`:128-135` 扫 `rpc('x')` 字面量） |
| 8 | `apps/desktop/src-tauri/src/engine.rs` | 749（非空） | 桥（生命周期/RPC/帧通道）+ 90 行手写 base64 + 80 行内联测试 | 机械拆 `base64.rs` + `frame_channel.rs`，生命周期/RPC 留主文件；**不建议**引入 base64 crate | 0.5 天 | 低 |

### 3.2 明确不建议拆（避免过度重构）

| 文件 | 理由 |
|---|---|
| `devices/scrcpy.py`(749 物理) / `ios_qt.py`(693) / `ios_mux.py`(671) | 单一职责的协议实现，行数来自协议本身；拆开只会把「一份协议」切成互相 import 的碎片 |
| `core/recognizer.py`(826) | 识别器插件家族 + 统一接口，属正常聚合 |
| `sessions/*`（device 650、execution 536…） | 已按职责拆分且有文档（`docs/session-architecture.md`）+ 护栏测试，是全仓模块化样板；`DeviceSession` 是聚合根，门面转发**不是重复** |
| `lib/pinyin-lite.ts`(1814) | 手写数据表，非生成物；建议拆「数据 + 查询函数」并补 5 行单测，但不按「大文件」处理 |
| `site/*` CSS | 独立营销站（不在 pnpm workspace、零 import 桌面端）；jscpd 70 tokens 下 0 重复；`theme.css` 是「最后加载的覆盖层」，不要和 `base.css` 机械合并 |
| `features/device/YoloRecognizerDialog.tsx`(1411) | 已拆出 `YoloVideoStage` / `YoloSettingsPanel` / `useYoloRecording` 等子件，剩余是组装 + 文案；优先级低于 ScreenPane |

---

## 4. 重复代码与复用机会

### 4.1 客观重复率（jscpd 3.5.10，min-tokens=70，`--max-lines 100000`）

| 区域 | 重复率 | 说明 |
|---|---:|---|
| `engine/src` | **0.95%**（235 行/17 块） | sessions 4.61% 里约一半是门面转发（假重复）、devices 1.91%、core 1.65%、rpc 0.42% |
| `apps/desktop/src` 生产 | **0.91%**（442 行/18 块） | `features/device` 5.18% 几乎全来自 `OcrRecognizerDialog` ↔ `RecordOverlay` 一对；lib/stores/recognizers/debug/events 均为 0% |
| 前端测试 | 5.36% | 多为「每个场景把前置状态写清楚」的 arrange，**不建议抽** |
| `engine/tests` | 1.77% | 仅 2 处跨文件工厂值得收 |
| Rust / site CSS | 0% | — |

> 口径提醒：jscpd 默认 `--max-lines 1000` 会静默跳过大文件（本仓恰好有大文件），必须放宽；且重复块互相重叠，**不能相加当删除量**。

### 4.2 值得抽的 5 个模块（净减合计约 350~430 行）

| # | 抽取物 | 现状 | 方案 | 净减 | 风险 |
|---:|---|---|---|---:|---|
| 1 | 前端「识别器草稿」共享 | `OcrRecognizerDialog.tsx` 60.1%、`RecordOverlay.tsx` 54.2% 被判重（各 181 行、10 个重叠块：点选范围/阈值/注册归属/保存取消） | `features/device/draft-recognizer.ts`（`useDraftRecognizer`）+ `DraftRecognizerFields.tsx`（PickSize/Threshold/Register/Actions），两对话框保留各自专属区 | ~160 | 中（两测试文件守 testid） |
| 2 | 引擎 worker 进程/IPC 基础 | OCR 与 YOLO 各自实现 `_ipc_*`（`yolo.py:33` 反向 import `ocr.py`）、`_stop_worker`、Popen/ready、worker 主循环 | `core/worker_ipc.py` + `core/worker_process.py`；`ocr.py` 保留旧名别名（测试 monkeypatch 依赖） | ~70-90 | 中（并发语义） |
| 3 | 设备默认 click/swipe | `windows:1619-1637` / `ios:1684-1702` / `ios_worker:637-655` / `macos:525-534` / `scrcpy:519,550` 都是 `play_tap` + `play_swipe_path` | 上提到 `Controller` 默认实现或 `devices/touch_defaults.py`；**保留** Android（控制通道）、macOS click（AX 策略）、synthetic（记录）的覆写 | ~45-55 | 低 |
| 4 | RPC 参数/路径样板 | `_require_str/_optional_str/_flag`、`_abs/_same_path` 手抄 | `rpc/params.py`；`workspace.norm_path/same_path` 公开复用 | ~25 | 低 |
| 5 | 前端小工具合集 | `messageOf` 4 份定义；弹层「点外/Esc 关闭」3 份；`NormRect` 3 处本地重声明；`flow-structure.ts:272-280` 未被引用的 `disconnectSteps`；`ScreenPane:806-826` 手写坐标换算 | `lib/errors.ts`、`lib/use-dismiss-on-outside.ts`、`NormRect` 归 `types.ts`、删死代码、复用 `canvasPointToPixels` | ~55-70 | 低 |

另外：契约常量有 **1 处真实漂移**——引擎会发 `transition_retry`（`state_machine.py:313`），前端 `TraceEventType`（`types.ts:156-194`）没有它，事件栏也没有对应色调。建议补 3 条只读断言（events ⊆ union、`ACTION_TYPES` ⊆ TS 并集、多目标策略 id 集合相等），**不要上代码生成**：`test_contract.py` 已守 7 组关系（77 方法 / 14 通知 / 65 处 `rpc()` / 28 条握手清单 / 步骤类型）。

### 4.3 明确不建议抽（避免「为抽象而抽象」）

- **不合并两套执行引擎**（`state_machine` 与 `flow_engine`）：flow 与 v3 状态机的行为差异是产品语义；定位逻辑同源（`_resolve_point` 等 Jaccard 72.1%，不是传言中的 95%），只值得抽纯函数 `core/positioning.py` 并补 parity 测试。
- **不做设备坐标/DPI/几何抽象**：各平台像素语义不同（`width` vs `width-1`、窗口偏移、clamp），而且 §4.5 要求像素只在 `devices/` 内。
- **不统一 `_as_int` 4 个变体**：4 份语义不同（抛错 / `round` / fallback），强行合并会改变校验行为。
- **不动 `sessions/device.py` 门面转发**、**不动 `rpc/stdio.py` 信封**（已集中）、**不动 `Event/FrameNotifications` 基类**（投递语义不同：有界批量 vs latest-only）。
- **不抽 63 处 `instanceof Error`**（多数是一行内联），只收 4 份同名 `messageOf`；33 处硬编码 hex 属「token 化」任务，不是重复代码。
- **测试内 arrange 重复不抽**，只迁移 3 处跨文件工厂到 `src/test/factories.ts`。

---

## 5. 质量门禁与测试现状（本次最重要的发现）

在本 checkout 上按 `.github/workflows/ci.yml` 逐项复跑：

| 检查 | 结果 | 明细 |
|---|---|---|
| `tsc --noEmit` | ✅ | — |
| `pnpm build` | ✅ | 产物正常 |
| `eslint` | ❌ 4 error / 16 warning | `session.store.ts:1304,1344`、`graph.live.test.ts:159` 的 `no-floating-promises`；`graph.store.ts:959` 的 `require-await` |
| `vitest` | ❌ **24 failed / 963**（10 文件） | 见下 |
| `prettier --check` | ⚠️ 405 文件 | **Windows 检出差异**：`core.autocrlf=true`，索引 LF / 工作区 CRLF；CI（Linux）不触发。唯一索引内是 CRLF 的文件：`engine/.../rpc/session.py` |
| `ruff check` | ❌ 3 | `recognizer.py:604`、`rpc/session.py:367`（F841）、`sessions/yolo.py:346`（W291） |
| `ruff format --check` | ❌ 11 文件 | 真实格式漂移（换行/括号），非 CRLF |
| `mypy` | ❌ 62 error / 14 文件 | **全在 `tests/`**；`src/` 干净（与 `execution-plan.md` §6.1 记录一致） |
| `pytest` | ❌ **1 failed / 1 165** | `test_session_modules.py:270`：`DeviceSession.preview_yolo` 新增 `roi=None` 参数，但「公共签名护栏」没同步 |
| `cargo clippy -- -D warnings` | ❌ 1 | `lib.rs:33` redundant closure（clippy 1.98 新 lint） |
| `cargo test` | ✅ 4 passed | — |

**前端 24 个失败的性质：测试没跟着重构更新，不是环境问题。** 典型：
- `GraphToolbar.test.tsx` 找 `title="停止当前工作流（…）"`、`DevicePopover.test.tsx` 找「在『本机窗口』Tab 里挑一个窗口…」、`App.test.tsx` 找「布局」——这些字符串**在实现里已经不存在**（只有测试还有）；
- `graph.live.test.ts`（对象身份）、`graph.parallel-resize.test.ts`（分支标记）、`session.recognizer-enabled.test.ts`、`session.rename-recognizer.test.ts` 等是行为断言失败，说明 store 重构后预期没有同步。

**根因（按重要性）：**

1. **重构后没有跑/更新测试**：`docs/execution-plan.md` §6.2 记录 2026-10-18 时 vitest 662 passed、eslint 0 error、`mypy src` 0 报错；5 天后（release 前）已变成 963 个用例里 24 个红。上一轮 `refactor.md` 之后新增的 UI 改动没有同步测试。
2. **开发工具版本不锁**：`mypy>=1.11`→2.4.0、`ruff>=0.6`→0.17.0、clippy 随 stable 1.98，新检查不断累加；`execution-plan.md` §6.1 已经承认「tests 里 19 个既有报错」，如今 62 个。
3. **规则没进编辑器/CI 的硬门**：没有 pre-commit；R3/R6 的 ESLint 规则没配；R1/R2 的 ruff TID 没配。

**直接后果：现在任何「移成员 / 拆文件」的重构都缺少可信回归网。** 这决定了下面路线图的第一步不是「拆」，而是「修绿 + 加守卫」。

---

## 6. 与上一轮 `docs/refactor.md`（2026-10-19）的对照

| 上一轮建议 | 现状 |
|---|---|
| 删死代码 / 修口径漂移 6 处 | ✅ 已做（`refactor.md` §1-2） |
| 契约守卫「止血版」 | ✅ 已做：`test_contract.py` 7 条断言 |
| `SingleScreen` 合并进 `useScreenSurface` | ✅ 已做，`ScreenPane` 当时 1590 行 → **现在 2097 行**（又长回去 500 行） |
| 拆 `ScreenPane`（ScreenGrid/MaterialArea/TouchFeedback/EmptyState） | ❌ 没做（本报告 §3.1-2） |
| 拆 `stores/graph.store.ts`、`stores/session.store.ts` | ❌ 没做，且又长了（1245→1216、1138→1633） |
| 拆 `lib/rpc.ts` | ❌ 没做（890→1179） |
| 拆 `core/flow_engine.py` | ❌ 没做（1430→2052） |
| `_as_int` / `_same_path` / RPC 参数样板收口 | ❌ 没做 |
| 契约「治本版」代码生成 | ❌ 没做（也**不建议**做，见 §4.2） |

结论：上一轮的判断没有过时，本轮不推翻它，只是补两件事：**先修门禁**、**按成本/风险重排执行顺序**。

---

## 7. 建议路线图

### P0：修安全网（1-2 天，先做，否则后面都不可信）

1. 门禁回绿：修 24 个前端失败测试（要么更新预期、要么删掉已废弃用例并说明）+ 引擎 `preview_yolo` 签名测试；eslint 4 处、ruff 3 处 + `ruff format` 11 个文件、`mypy` 62 个 tests 报错（可先加 `tests.*` 放宽规则并登记欠账）、clippy 1 处。
2. 加 `pre-commit`（或者至少提交前脚本）：`eslint --max-warnings=0`、`ruff`、`mypy src`、`vitest run`。
3. 修 **R1**：`core/ports.py` + `devices/base.py` re-export + 3 处 import 改向（0.5 天，全仓改动面最小、收益最高）。
4. 落地两条规则：ruff `flake8-tidy-imports.banned-api`（禁 `gamepilot.rpc`/`gamepilot.devices` 被 core 引用）+ ESLint `no-restricted-imports`（R6，先 warn）+ 一条 ast 依赖方向测试。
5. 补 3 条契约断言（事件类型 / 动作类型 / 多目标策略），修 `transition_retry` 漂移。

### P1：结构整改（1-2 周）

6. 拆 `rpc/session.py` → 5 个域模块（顺序：recording → run → inference → graph → recognizers；`test_contract.py` 自动守）。
7. 抽 §4.2 的 5 个重复模块（顺序：契约守卫 → 前端小工具 → 设备默认 click/swipe → RPC params → worker IPC → 识别器草稿）。
8. 拆 `ScreenPane.tsx`（6 步，testid 不变；顺带删重复诊断 effect、修跨窗口日志串台）。
9. 拆 `engine.rs` → `base64.rs` + `frame_channel.rs`（0.5 天，机械）。

### P2：大件与长期（2-4 周，按需）

10. `stores/session/*` + `stores/graph/*` + 解 `ui ↔ session` 环（`workflowRootKey` 族提 `lib/workflow-root.ts`）。
11. `flow_engine.py` 分层（先 `action_exec` / `action_target`，再分等待/触控；与 `state_machine` 共用动作执行）。
12. `windows.py` / `ios.py` 拆 FFI 与传输层。
13. `lib/rpc.ts` 按域拆（**先**改 `test_contract.py` 的 `FRONTEND_RPC`）。
14. `docs/CONVENTIONS.md` §1 目录树更新（缺 `sessions/`、`frames.py`、`workspace.py` 等；`components/ui` 实际不存在）。

### 明确不做

合并两套引擎、设备坐标/DPI 抽象、`sessions` 门面删除、`site` CSS 合并、`pinyin-lite` 当大文件拆、为重复率而设指标。

---

## 8. 附录：方法与可复核命令

- 三份明细报告：`.trash/audit/engine.md`（575 行）、`.trash/audit/frontend.md`（946 行）、`.trash/audit/reuse.md`（457 行）。全部结论带 `file:line`，审查期间源码零改动（`git status` 干净）。
- 复跑门禁：

```powershell
cd S:\game\Gamepilot-latest
pnpm -r lint; pnpm -r typecheck; pnpm -r test; pnpm build
cd engine
uv run ruff check .; uv run ruff format --check .; uv run mypy; uv run pytest -q
cd ..\apps\desktop\src-tauri
cargo clippy -- -D warnings; cargo test
```

- 复跑重复率（jscpd）：

```powershell
pnpm dlx jscpd@3 engine/src --min-tokens 70 --min-lines 5 --max-lines 100000 --max-size 5mb `
  --format python --reporters json --output "$env:TEMP\gp-reuse-audit2\engine"
```

- 行数口径：本报告用**物理行**（含空行）；此前会话里引用的数字是 `Measure-Object -Line` 的**非空行**，两者差 8~11%，排序不变。
- 已知环境差异：`prettier --check` 在 Windows 检出（`core.autocrlf=true`）下会报 405 个文件，属换行符差异，非代码问题；`mypy`/`ruff`/`clippy` 使用较新版本，部分红项来自工具升级而文档未同步。

---

## 9. 本轮已执行的优化（2026-10-26，P0 落地记录）

> 本节记录审查后立即执行的第一批改动。目标只有两个：**把门禁修绿**、**把「只靠人」的架构规则变成机器守卫**。

### 9.1 门禁：从「红」到全绿（独立复跑）

| 门禁 | 审查时 | 现在 |
|---|---|---|
| 前端 `eslint` | 4 error / 16 warn | **0 error** / 45 warn（新增 R6 规则产生） |
| 前端 `vitest` | 24 failed / 963 | **963 passed**（122 文件） |
| 前端 `tsc --noEmit` | 通过 | 通过 |
| 前端 `pnpm build` | 通过 | 通过 |
| 引擎 `ruff check` | 3 error | All checks passed |
| 引擎 `ruff format --check` | 11 文件未格式化 | 157 files already formatted |
| 引擎 `mypy` | 62 error | **Success: 0 issues（149 files）**，未新增任何 `type: ignore`、未放宽配置 |
| 引擎 `pytest` | 1 failed / 1165 | **1167 passed / 4 skipped** |
| Rust `cargo clippy -D warnings` | 1 error | 通过（`lib.rs` redundant closure） |
| Rust `cargo test` / `cargo fmt --check` | 通过 / 未跑 | 通过 / 通过 |

### 9.2 架构规则：从「文档」到「机器守」

| 改动 | 内容 |
|---|---|
| **R1 修复** | 新增 `engine/src/gamepilot/core/ports.py`，把 `Controller` 抽象、`SUPPORTED/GAME/ACTION_KEYS`、触控入参校验从 `devices/base.py` 迁入；`devices/base.py` 显式 re-export（历史 import 路径不变）；`core/{actions,flow_engine,state_machine}.py` 改从 `core.ports` import。**core 不再反向依赖 devices（此前 3 处真实违反）** |
| **R1/R2 守卫** | 新增 `engine/tests/test_import_direction.py`：AST 扫描全包 import，按层级禁 `core→devices/rpc/sessions`、`devices→rpc/sessions`、`sessions→rpc`，并断言 `devices.base` 的 re-export 仍然可用 |
| **R6 落地** | `eslint.config.js` 按 feature 逐目录配置 `no-restricted-imports`（排除自身的 glob），跨 feature import 现在会报警告（存量 45 处，清完升 error） |
| **契约守卫** | `engine/tests/test_contract.py` 新增 3 组断言：引擎 `_emit("x")` 事件 ⊆ 前端 `TraceEventType`；`ACTION_TYPES` ⊆ 前端动作联合；多目标策略 id 集合相等 |
| **契约漂移修复** | 引擎会发的 `transition_retry` 此前前端没声明：已补进 `types.ts` 的 `TraceEventType` 与 `EventFeed` 的色调映射 |
| **规范文档** | `docs/CONVENTIONS.md` §1 目录树补 `sessions/`、`core/ports.py`、`frames.py` 等（原树已过期）；R1/R2/R6 的「怎么检查」改为实际手段；§14 记 v1.2 |

### 9.3 顺手修掉的真实 bug（由「测试漂移」暴露出来）

修门禁时发现：`76c0369 chore: sync later local workspace snapshot` 用旧快照覆盖了较新的实现，而测试与注释描述的是更新后的意图。恢复的行为：

1. 旧图默认触发块被写回 `schedule(at:09:00)` → 打开旧图会自动装一个每天 9 点的定时任务；已恢复 `manual`。
2. `updateRecognizerSearch` 是空 stub → 旧引擎缺 `recognizer.search` 时的回滚静默失效；已恢复真实 patch。
3. `updateLive` 每帧重建全部设备图/识别器对象（画布 memo 全失效 → 投屏卡顿回归），且 `live.activeStepIds` 全链路丢失；已恢复对象身份保持与 activeStepIds 传递。
4. `setGraph` 忽略 `renamedRecognizer` → 改名后步骤参数里的 `rec` 仍指旧 label；已同步改写引用。
5. `updateFlowStep` 不处理并行分支数 → 增减分支留下孤儿/缺失 `parallelbranch` 标记；已接入既有 `resizeParallelBranches`。
6. 停用识别器只清 `frames.detections`、不清 graph live → 画布继续显示旧分数；已同步清 live 命中。
7. 设备断线时 `engineRunRevisions` 被写成 `+∞` → 新 session 的低 revision 永远被判过期，运行态无法恢复；已改为删除。
8. 丢失运行态时没有停止入口、本机窗口伪设备的 Tab 提示丢失；均已补回。

> 这些不是测试改绿带来的副作用，而是恢复实现与注释/测试共同描述的产品意图。改动文件与逐条理由见本轮提交摘要（`apps/desktop/src/stores/{graph,session}.store.ts`、`features/graph/GraphToolbar.tsx`、`features/device/DevicePopover.tsx`、`App.test.tsx`）。

### 9.4 下一批（P2，本批已把 P1 做完，见 §10）

- 拆 `ScreenPane.tsx`（当前 2049 行，6 步、testid 不变）；
- 清掉 44 处 R6 跨 feature 依赖（提 `lib/`、Run 三件移 `layout/`），然后把 R6 从 warn 升 error；
- `stores/session/*` + `stores/graph/*` 拆分并解 `ui ↔ session` 环；
- `flow_engine.py` 分层；`windows.py` / `ios.py` 拆 FFI/协议层；
- `lib/rpc.ts` 按域拆（先改 `test_contract.py` 的 `FRONTEND_RPC` 单文件假设）；
- `rpc/session.py` 剩余可拆项：`SessionManager.connect/_connect_locked`、`_call_workflow` 子流程编排、`recognizers` 的 enabled 同步、`template_image` 编码。

### 9.5 复验命令

```powershell
cd S:\game\Gamepilot-latest
pnpm -C apps/desktop lint; pnpm -C apps/desktop exec tsc --noEmit
cd apps/desktop; pnpm exec vitest run
cd S:\game\Gamepilot-latest\engine
uv run ruff check .; uv run ruff format --check .; uv run mypy; uv run pytest -q
cd ..\apps\desktop\src-tauri
cargo clippy -- -D warnings; cargo test; cargo fmt --check
```

---

## 10. P1 落地记录（2026-10-26 第二批）

三条互不重叠的轨道并行完成，工作树未提交（如需提交建议按轨道拆 3 个 commit）。

### 10.1 引擎 RPC 分域（§3.1-1）

| 文件 | 行数 | 内容 |
|---|---:|---|
| `rpc/session.py` | **1281 → 404** | 只留 `SessionManager` + `register(server)` 聚合器 + `_create_controller` 兼容薄包装 |
| `rpc/params.py` | 68 | `coerce/require_str/optional_str/require_float/flag/require_name`（session 与 workflows 的重复 helper 收口，语义逐字一致） |
| `rpc/device_factory.py` | 270 | `device_id_for/parse_device_uri/create_controller/_ios_slot_taken` + 13 个设备会话 handler |
| `rpc/recording.py` | 119 | `recording.*` + `record.action/template/ocr`（8） |
| `rpc/run.py` | 130 | `run.*` / `breakpoint` / `timeline` / `evidence*`（8） |
| `rpc/inference.py` | 157 | `ocr.*`（4）+ `yolo.*`（7） |
| `rpc/graph.py` | 179 | 图编辑域（9） |
| `rpc/recognizers.py` | 219 | 识别器域（11） |
| `rpc/workflows.py` | 265 → 229 | helper 改用 `params.py`，行为不变 |

- 60 个 handler **一个不少**：运行时注册 76 = 5 builtin + 1 devices + 10 workflows + 60 拆出；`engine/tests/test_contract.py` **未改**仍双向全绿。
- 零循环 import：域模块只在 `TYPE_CHECKING` 下 import `SessionManager`，运行期靠 `register(server, manager)` 闭包；`session.py` 顶层 import 域模块。
- `_create_controller` 保留为 `session.py` 的模块级薄包装（测试 monkeypatch 依赖），真正实现下沉到 `device_factory.create_controller(resolve, ...)`。

### 10.2 引擎重复收口（§4.2-2/3）

- 新增 `core/worker_ipc.py`(78) + `core/worker_process.py`(89) + `devices/proc.py`(50)：OCR/YOLO 的 IPC、spawn/stop、worker 主循环从 2~4 份收敛为单点；`yolo.py` 不再反向 import `ocr.py`；`core/ocr.py` 保留 `_ipc_*`/`_stop_worker` 等兼容别名（测试 monkeypatch 依赖）。
- 设备默认 `click/swipe` 上提到 `core/ports.py` 的 `Controller`（`play_tap`/`play_swipe_path`），删掉 windows/ios/ios_worker 的 click+swipe 与 macos 的 swipe 覆写；**保留** macos AX click、android 控制通道、synthetic 记录、scrcpy 带 `steps` 的 swipe。
- 未加 `Controller.touch()` 默认实现：现有测试明确断言「未实现 touch 的子类 `hasattr(touch)==False`」，且 bezier 层靠 touch 缺失回退合成通道；改为私有 `_touch_channel()`，缺失时抛同文案 `NotImplementedError`。
- 行数：既有文件 −220 物理行，新共享模块 +217（含文档）→ **净行数≈0**，真实收益是 4 份 spawn/stop、2 份 IPC、2 份 worker 主循环收敛到单点。

### 10.3 前端重复收口（§4.2-1/5）

- **识别器草稿共享**：新增 `features/device/draft-recognizer.ts`(106) + `DraftRecognizerFields.tsx`(218)；`OcrRecognizerDialog.tsx` 302→128、`RecordOverlay.tsx` 335→153（删 356 行重复）。jscpd 的 10 个重叠块收敛为单份实现，`data-testid`/文案/专属区全部保持。
- **小工具**：`lib/errors.ts::messageOf`（4 份定义合并）、`lib/use-dismiss-on-outside.ts`（3 处弹层关闭逻辑，保留 resize/焦点恢复）、`NormRect` 上移 `types.ts`（顺带消一处 device→graph 依赖）、删 `flow-structure.ts` 零引用 `disconnectSteps`、十字准星改用 `canvasPointToPixels`。
- **ScreenPane 诊断**：新增 `useScreenSizeDiagnostics.ts`，两段逐字重复 effect（deps 不一致的潜在 bug）收敛为一处。
- 净减 −29 行（低于审计 §4.2 的 ~160 估算：判重块确实删净，但共享模块自身需要 ~320 行；收益是「10 块重复 → 1 份实现」，不是行数）。

### 10.4 本批门禁（独立复跑，全绿）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | 0 error（44 warn）/ 通过 / **963 passed** / 通过 |
| 引擎 `ruff check` / `ruff format --check` / `mypy` / `pytest` | All passed / 167 files / **Success: 159 files** / **1167 passed / 4 skipped** |
| Rust `clippy -D warnings` / `fmt --check` / `test` | 通过 / 通过 / 4 passed |

### 10.5 变更规模

- `git diff --stat`（只算已跟踪文件）：**70 files changed, +899 / −2225**；
- 新增源码文件 17 个共 **2116 行**（含文件头文档注释；不含本报告）；
- UI 冒烟：`pnpm tauri dev` 热更新后主窗口正常（引擎已就绪、工作区加载、无错误条）。

---

## 11. P2 落地记录（2026-10-26 第三批）

四条轨道并行完成（R6 / stores / flow_engine / 设备层），外加 Lead 的 `lib/rpc.ts` 分域。工作树未提交。

### 11.1 R6 跨 feature 依赖：29 → 0，规则升 error

- `eslint.config.js` 的按 feature `no-restricted-imports` 从 `warn` 升为 `error`；lint 警告 44 → 15（剩余全是 react-refresh 既有项），并用临时 probe 验证新规则确实会报 error。
- 移动：纯逻辑/跨域提交动作 → `lib/`（`recognizer-name`、`task-name`、`touch-gesture`、`yolo-example-thumbnail`、`flow-click-region`、`flow-coord-utils`、`flow-click-params`、三个 pick-commit、`native-dialog`、`workflow-io`、`workspace-tree`、`workflow-name`）；组合型共享 UI → `layout/`（`RunBusySpinner`(含 RunLiveDot)、`RunTargetsMenu`、`RecognizerPicker`、`TemplateThumb`、`YoloExampleGallery`、`WorkflowNameForm`）；`DebugDrawer` 删除、Tab 组装移入 `layout/BottomDock::DockContent`。
- 边界决策：`lib` 收纯逻辑 + 需要 store 的跨域提交动作；`layout` 收组合型共享 UI；`YoloRecognizerDialog` 留 device（画面相关），`RecognizerPicker` 上移 layout，避免双向依赖。
- 收尾：stores 拆分完成后删除了两个临时 re-export 门面（`features/.../flow-click-params.ts`、`features/library/workspace-tree.ts`），消费方直接指向 `lib/`。

### 11.2 stores 拆分 + 解 ui↔session 环

| 文件 | 行数 |
|---|---:|
| `stores/session.store.ts` | **1650 → 359**（门面/状态/连接/手动控制） |
| `stores/session/{types,access,transport,engine-events,run-control,recognizers,workflows,graph-sync,event-buffer,library-access}.ts` | 148/63/242/425/282/353/133/36/34/22 |
| `stores/graph.store.ts` | **1386 → 779**（门面 + 图数据动作） |
| `stores/graph/{core,live,persistence}.ts` | 341/160/238 |
| `lib/workflow-root.ts` | 37（零 import） |

- 解环：`ui.store` 不再 import `session.store`，各 store 统一走 `stores/session/access.ts` 叶子句柄（session.store 加载时注册）；`await import()` 遮环 4 处全部消除；import 图 DFS **无环**。
- 公开导出名与 HEAD 完全一致（`useSessionStore`/`FrameState`/`withDeviceSession`/`recoverDisconnectedSession`、graph 的 7 个导出名），既有 import 路径不变。
- 上一批修复的 store 行为（manual 默认触发、updateLive 身份保持、并行分支重建、recognizer 清 live、run revision fence）原样保留。

### 11.3 flow_engine 分层 + 双引擎动作执行收口

| 文件 | 行数 |
|---|---:|
| `core/flow_engine.py` | **2050 → 1332（−35%）** |
| `core/state_machine.py` | 666 → 616 |
| `core/bezier_trajectory.py` | 662 → 444 |
| 新增 | `action_target`(126) / `action_exec`(353) / `flow_blocks`(144) / `flow_touch`(168) / `flow_parallel`(96) / `flow_timing`(127) / `flow_steps`(388) |

- 落点解析收口到 `action_target` 纯函数（`anchor_of`/`resolve_points`/`resolve_point`），两个引擎共用；fail-fast / allow_auto / flow 的 `random_in_rect` 参数化保留差异。
- 设备动作执行收口到 `action_exec`（从 bezier 迁入 `execute_tap/swipe/drag/play_*` 与 `ActionDeferred/Cancelled`），bezier 顶部显式 re-export，旧 import 路径不变。
- “等待/超时 → `flow_timing`、触控调度 → `flow_touch`、并行编排 → `flow_parallel`、块结构 → `flow_blocks`、步骤执行 → `flow_steps`”；`FlowEngine` 保留同名薄委托，公开 API/属性/事件名/时序零变化。
- 新增 `tests/test_action_parity.py`（23 例）：12 组 action/detection 下两引擎落点逐字一致；失败语义差异（state 记事件继续 vs flow 抛步骤失败）被测试钉住；`random_in_rect`/selection telemetry 确认为 flow-only。
- 明确未拆：`_advance` 主循环（分派重构高风险）、`_try_delay` 等（`test_random_delay` patch 锚点在 flow_engine）、循环/条件块游标、引擎状态/事件层、并行分支私有字段直写。

### 11.4 设备层拆分

| 文件 | 行数 |
|---|---:|
| `devices/windows.py` | **1730 → 866**（控制器/输入通道/前台后台策略/发现） |
| `devices/win32_api.py` | 新增 714（ctypes 常量/结构体、`_Api`、DPI、WinWindow、窗口枚举/坐标） |
| `devices/win32_capture.py` | 新增 258（DIB、PrintWindow、BitBlt、WGC `_WgcGrabber`、black_frame） |
| `devices/ios.py` | **1710 → 1091**（控制器/发现/版本门控/方向换算/隧道额度状态） |
| `devices/ios_tunnel.py` | 新增 506（TunnelSession + 库级隧道清理/隔离/错误翻译） |
| `devices/ios_hid.py` | 新增 207（HidBridge、Indigo 按键表、touch gate） |

- 历史 import 路径全部保留：`windows.__all__` 全量 + `_WgcGrabber`/`_utf16_units`；`ios` 侧 `TunnelSession/HidBridge/NAMED_BUTTONS/TOUCH_GATE_BLOCKED/几何/发现` + 测试直接改写的 `_TUNNEL_SLOT`/`_LIVE_SESSION`/额度函数；`ios_worker.py` 的 12 个 from-import 全部可用。
- 与 HEAD 对比顶层 def/class/常量名集合零丢失（脚本核验）。
- 剩余风险：`ios_tunnel._router()` 是唯一运行期延迟 import；`_force_release_stale_tunnel/_clear_dead_stack` 依赖真实 pymobiledevice3/PyTCP 状态，CI 只能覆盖错误翻译分支；QuickTime 私有 USB 配置仅模拟覆盖；新模块 logger 名变化（正文/文案未变）。
- `android_catalog` 未拆（按时间窗收尾）。

### 11.5 `lib/rpc.ts` 分域

`apps/desktop/src/lib/rpc.ts` **1179 → 14 行**（只剩 `export * from './rpc/index'`），实现拆到：

| 模块 | 内容 |
|---|---|
| `lib/rpc/transport.ts` | JSON-RPC 信封、引擎启动/停止、通知订阅、ping/诊断、`devLog` |
| `lib/rpc/devices.ts` | 设备扫描/连接、帧拉取、手动控制、本机窗口、模板截图 |
| `lib/rpc/graph.ts` | 图读写、识别器删除/改名 |
| `lib/rpc/run.ts` | run.*、断点、运行记录与证据 |
| `lib/rpc/recognizers.ts` | 模板/OCR/AI 识别器、帧缓冲、模型与组件 |
| `lib/rpc/recording.ts` | 录动作/模板/OCR、帧录制 |
| `lib/rpc/workflows.ts` | 项目/工作区/工作流 |

- `@/lib/rpc` 的 import 路径与全部类型导出不变（barrel re-export）。
- 同步修正了 `engine/tests/test_contract.py` 的单文件假设：`FRONTEND_RPC` 现在扫描 `rpc.ts` + `lib/rpc/*.ts`，契约测试仍全绿。

### 11.6 本批门禁（独立复跑，全绿）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | **0 error / 15 warn** / 通过 / **963 passed** / 通过 |
| 引擎 `ruff check` / `format` / `mypy` / `pytest` | All passed / 179 files / **Success 171 files** / **1188 passed / 4 skipped** |
| Rust `clippy -D warnings` / `fmt` / `test` | 通过 / 通过 / 4 passed |

### 11.7 规模与剩余

- 已跟踪文件：**137 files changed, +1399 / −10429**（拆分后大文件缩小的净效果；新增模块另计 53 个未跟踪源码文件）。
- 拆分后仍 >800 行的文件（按大小）：`ScreenPane.tsx` 2049、`pinyin-lite.ts` 1814（数据表）、`YoloRecognizerDialog.tsx` 1408、`flow_engine.py` 1332、`ios.py` 1091、`flow-edge-model.ts` 1038、`WorkspacePanel.tsx` 957、`ui.store.ts` 902、`FlowCanvas.tsx` 900、`android.py` 879、`windows.py` 866、`recognizer.py` 825。
- 剩余下一批候选：ScreenPane 6 步拆分（唯一真正的大件）；`stores→features` 两处反向依赖（`flow-cond-params`、`yolo-example-revision` 提到 lib）；`lib/recognizer-usage.ts` → `flow-step-meta`（lib→features 历史欠账）；`android_catalog`；`flow_engine._advance` 分派重构；`lib/rpc.ts` 拆分后清理 barrel 里不再需要的类型别名。

---

## 12. P3 落地记录（2026-10-26 第四批）

三条轨道：ScreenPane 拆分 / stores·lib 反向依赖清零 / android 发现层拆分。工作树仍未提交。

### 12.1 ScreenPane 拆分（审计里最后一个前端大件）

| 文件 | 行数 |
|---|---:|
| `features/device/ScreenPane.tsx` | **2049 → 289**（只剩壳：面板头 / 分支 / 布局 / 素材区 Panel） |
| `features/device/screen/overlays.tsx` | 371（`DetectionOverlay` / `OcrOverlay` / `SwipeTrail`） |
| `features/device/screen/single-screen.tsx` | 432（`SingleScreen` + 触控反馈类型/TTL） |
| `features/device/screen/material-area.tsx` | 584（`MaterialArea` / `ConnectedMaterialArea` / selector） |
| `features/device/screen/screen-grid.tsx` | 329（`ScreenGrid` / `GridTile` / 日志限频） |
| `features/device/screen/empty-state.tsx` | 115（`EmptyState` / `SeparatedWindowNotice`） |
| `features/device/screen/cursor.ts` | 31（`screenCursorClass` / `feedbackPointStyle`） |

- 行为零变化证据：从 HEAD 版提取 `data-testid` 字面量集合与新文件合集对比 **36 vs 36（missing 0 / added 0）**；代码按原块切分，class/文案/条件分支未改；`useScreenSizeDiagnostics` 继续复用。
- **测试文件一个未改**：6 个回归文件 / 1928 行 / 102 用例全过；device 目录 23 文件 / 231 用例全过。

### 12.2 stores/lib → features 反向依赖：29 → 0

- 新建 `lib/flow/`，迁入 `features/graph/flow/` 的 **27 个纯逻辑模块**（`flow-edge-model`、`flow-structure(-core)`、`flow-step-meta/ports/settings`、`flow-cond/delay/key/swipe/trigger-params`、`flow-selection`、`flow-hidden/pending-link/history/loop-progress`、`flow-layout/node-size/spacing`、`flow-branch-layout/drop-placement/drop-target`、`flow-mutations/palette-insert/disconnect/parallel-resize/wrap-loop`）；`yolo-example-revision` → `lib/yolo-example-revision.ts`。
- 原路径全部留 28 个 `export *` 门面，features 内部 46 处 import 与 122 个测试文件零改动；`stores/` 与 `lib/` 的 import 改指新 lib 路径（11 个文件）。
- 本轮继续清了最后 3 处（原本在 `features/device`）：`device-kinds` → `lib/device-kinds.ts`、`emulator-displays` → `lib/emulator-displays.ts`，features 侧留门面；`DotTone` 从 `layout/PanelShell` 迁到 `types.ts`（layout re-export），避免 lib→layout 反向依赖。
- **验收 grep**：`stores/**` + `lib/**` 里 `from '@/features/'` 命中 **0**（迁移前 29）；`lib/` 不再有 `@/features/` 依赖。

### 12.3 android.py 拆分

| 文件 | 行数 |
|---|---:|
| `devices/android.py` | **879 → 525**（`AndroidController` + 显式 re-export + monkeypatch 兼容入口） |
| `devices/android_catalog.py` | 新增 **464**（设备描述、`wm size`/`dumpsys`/多屏解析、`DisplayInfo`、adb 原语、模拟器端口探测、`discover`） |

- 与 HEAD 对比顶层 def/class/模块变量名集合 **零丢失**；运行期 `hasattr` 核对 35/35 名字存在，其中 32 个与 catalog 是同一对象（monkeypatch 语义不变）。
- `connect_local_emulators` 在 `android.py` 留薄包装（把本模块 `_port_open` 显式传入），保住 `test_device_discovery` 的 `monkeypatch android._port_open`。

### 12.4 跨栈契约修复（本批发现的连带问题）

前端把 `flow-step-meta.ts` / `flow-selection.ts` 改成门面后，`engine/tests/test_contract.py` 的固定路径扫不到常量（2 条测试红）。修复：`FRONTEND_FLOW_DIRS` 先找 `lib/flow/`、找不到退回 `features/graph/flow/`；`FRONTEND_RPC` 上一批已改目录扫描。契约守卫在「前端文件搬家」后仍持续有效。

### 12.5 本批门禁（独立复跑，全绿）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | **0 error / 15 warn** / 通过 / **963 passed** / 通过 |
| 引擎 `ruff` / `format` / `mypy` / `pytest` | All passed / 180 files / **Success 172 files** / **1182 passed / 4 skipped** |
| Rust `clippy` / `fmt` / `test` | 通过 / 通过 / 4 passed |

### 12.6 本批后仍 >800 行的文件（下一轮候选）

`YoloRecognizerDialog.tsx` 1408、`lib/flow/flow-edge-model.ts` 1038、`flow_engine.py` 1332、`ios.py` 1091、`WorkspacePanel.tsx` 957、`ui.store.ts` 902、`FlowCanvas.tsx` 900、`windows.py` 866、`recognizer.py` 825、`pinyin-lite.ts` 1814（数据表，不拆）。

---

## 13. P4 落地记录（2026-10-26 第五批）

三条轨道：状态/纯模型拆分、feature UI 拆分、windows 输入通道拆分。

### 13.1 `ui.store` 与 `flow-edge-model`

| 文件 | 行数 |
|---|---:|
| `stores/ui.store.ts` | **902 → 93**（初始态 + slice 工厂组装 + re-export） |
| `stores/ui/prefs.ts` / `types.ts` / `recording.ts` / `draft.ts` / `panes.ts` / `workflow-tabs.ts` / `flow-canvas.ts` / `context.ts` | 168 / 177 / 292 / 116 / 85 / 130 / 29 / 27 |
| `lib/flow/flow-edge-model.ts` | **1038 → 18**（仅 barrel） |
| `lib/flow/edge/{types,edges,legacy,linearize,mutations}.ts` | 26 / 130 / 202 / 461 / 243 |

- 公开导出集合与拆分前完全一致（ui.store 11 个、flow-edge-model 11 个）；既有 import 路径不变。
- 纯度：`stores/ui/*` 不 import `stores/session.store`（走 `session/access` 叶子句柄）；`lib/flow/edge/*` 不 import react/stores/features/layout。

### 13.2 `WorkspacePanel` 与 `FlowCanvas`

| 文件 | 行数 |
|---|---:|
| `features/library/WorkspacePanel.tsx` | **957 → 80** |
| `features/library/workspace/{use-workspace-panel.ts,WorkflowRow.tsx,WorkspaceRow.tsx,WorkspaceChrome.tsx,constants.ts}` | 394 / 221 / 217 / 183 / 20 |
| `features/graph/flow/FlowCanvas.tsx` | **900 → 41** |
| `features/graph/flow/canvas/{use-flow-canvas-state.ts,use-flow-canvas-interactions.ts,FlowCanvasView.tsx,flow-canvas-utils.ts}` | 388 / 307 / 342 / 15 |

- 导出名/props 不变；`workspace-*` / `workflow-*` / `flow-canvas` / `flow-notice` / `flow-edge-actions` 等 testid 原样；测试文件未改。
- CONVENTIONS §12.6-8 的受控 React Flow 约定保持（自己接 `onNodesChange`、拖动坐标本地表、`onNodeDragStop` 落盘）。

### 13.3 `windows.py` 输入通道拆分（含一次 Lead 复核）

- 新增 `devices/win32_input.py`（245 行）：SendInput（`screen_abs`/`send_global`/`send_key_global`）、窗口消息（`deliver_message`/`send_mouse_message`/`post_key_message`）、焦点/光标（`is_foreground`/`ensure_foreground`/`restore_previous_focus`/`restore_cursor`）、文本码元；`windows.py` 866 → **823**（控制器 + 编排 + 兼容 re-export）。
- 该轨道一度把 `WindowsWindowController.click/swipe`（P2 已删、由 `core.ports.Controller` 默认实现接管）按 HEAD 补回，理由是「基类默认会抛 NotImplementedError」。Lead 复核：`Controller.click/swipe` 的默认实现是 `play_tap/swipe_path(self._touch_channel(...))`，Windows 有 `touch`，**不会抛错**；故删除补回的两段（重复实现），并用假 Controller 验证 `click/swipe → touch` 共 19 个事件正常；windows 测试全绿。同时清理了因此产生的未使用 import。
- 兼容：`_utf16_units` 与 51 个 HEAD 顶层名显式 re-export（不进 `__all__`），HEAD 顶层名 94/94 运行期可访问。

### 13.4 本批门禁（独立复跑，全绿）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | **0 error / 15 warn** / 通过 / **963 passed** / 通过 |
| 引擎 `ruff` / `format` / `mypy` / `pytest` | All passed / 181 files / **Success 173 files** / **1188 passed / 4 skipped** |
| Rust `clippy` / `fmt` / `test` | 通过 / 通过 / 4 passed |

### 13.5 收敛情况

已跟踪：**170 files changed, +1845 / −19839**（累计五批拆分；新增模块另有未跟踪文件）。剩余 >800 行（不含数据表）：

| 行数 | 文件 | 说明 |
|---:|---|---|
| 1408 | `features/device/YoloRecognizerDialog.tsx` | 唯一剩下的前端大件；已拆子件，剩余是弹窗组装/状态 |
| 1332 | `core/flow_engine.py` | 已拆 7 个子模块；剩余 `_advance` 主循环等高风险部分（审计建议单开任务） |
| 1091 | `devices/ios.py` | 已拆 tunnel/hid；剩余是控制器/发现/QuickTime 兜底（协议实现，拆分风险高） |
| 825 | `core/recognizer.py` | 识别器插件家族，审计明确「不建议拆」 |
| 823 | `devices/windows.py` | 控制器 + 编排 + 兼容 re-export；可再清兼容别名（约 -60 行） |
| 1814 | `lib/pinyin-lite.ts` | 手写数据表，不拆 |

---

## 14. P5 落地记录（2026-10-26 第六批）

三条轨道：Yolo 弹窗拆分、windows 兼容层清理、ios 发现层拆分。

### 14.1 `YoloRecognizerDialog`

| 文件 | 行数 |
|---|---:|
| `features/device/YoloRecognizerDialog.tsx` | **1408 → 210**（壳：外层/标题/设置台传参） |
| `features/device/yolo-dialog/use-yolo-dialog.ts` | 984（弹窗状态机 + RPC 聚合 + 录制会话/快捷键） |
| `features/device/yolo-dialog/use-yolo-frames.ts` | 347（帧缓存/懒取/LRU/并发去重/时间轴） |
| `features/device/yolo-dialog/YoloDialogStage.tsx` | 138（左栏舞台，复用 YoloVideoStage / PlaybackToolbar / RecordingPanel） |
| `features/device/yolo-dialog/YoloDialogFooter.tsx` | 50 |
| `features/device/yolo-dialog/types.ts` | 49 |

- 导出名/props 与 `yolo-*` testid 保持；`YoloRecognizerDialog.test.tsx`（747 行、25 用例）未改并全过。

### 14.2 `windows.py` 兼容 re-export 清理

- 823 → **709**：删除 `_HEAD_TOP_LEVEL_COMPAT` 与 51 个无引用兼容名（38 个 win32_api 结构/常量、10 个查找函数、3 个 DIB 辅助），逐个用 `engine/src` + `engine/tests` 的引用/monkeypatch 证据确认。
- 保留 35 个 import：`_utf16_units`（测试直接读）、`_WgcGrabber`（测试构造 + 抓图用）与 16 个 `__all__` 公开名；符号核验：HEAD 顶层名中被引用的 12 个与 `__all__` 16 个全部 `hasattr`，missing `[]`。

### 14.3 `ios.py` 拆出 `ios_catalog.py`

| 文件 | 行数 |
|---|---:|
| `devices/ios.py` | **1091 → 860**（`IosController` + 隧道额度全局状态 + `screen_size`/`discover` 薄包装 + 显式 re-export） |
| `devices/ios_catalog.py` | 新增 **309**（`IosDevice`/`normalize_udid`/`list_devices`/`discover`/lockdown 读取、版本门控、方向与 digitizer 换算、截图尺寸读取） |

- 刻意保留未拆（测试 patch 点强耦合）：`screen_size` 留 ios.py（tests patch `ios._SCREEN_SIZE_CACHE` 与 `ios._read_screen_size`，后者以 `as` re-export 回来仍可 patch）；`discover` 留薄包装并注入 `list_devices_fn/screen_size_fn`（沿用 android 先例）。
- 符号零丢失：HEAD ios.py 顶层 56 个 def/class/常量运行期全部可访问，并补回上一轮拆分漏掉的 3 个 HEAD 名（`HID_CALL_TIMEOUT`/`asyncio_sleep`/`_friendly_tunnel_error`）；`ios_worker.py` 12 个 from-import 可用。

### 14.4 本批门禁（独立复跑，全绿）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | **0 error / 15 warn** / 通过 / **963 passed** / 通过 |
| 引擎 `ruff` / `format` / `mypy` / `pytest` | All passed / 182 files / **Success 174 files** / **1188 passed / 4 skipped** |
| Rust `clippy` / `fmt` / `test` | 通过 / 通过 / 4 passed |

### 14.5 收敛对照（审计清单 → 现状）

| 审计项 | 状态 |
|---|---|
| R1（core→devices） | ✅ 已修（`core/ports.py` + 依赖方向测试） |
| R6（features 互引） | ✅ 29 → 0，ESLint 升 error |
| §11.3（RPC 堆 session.py） | ✅ 1281 → 404，7 个域模块 |
| `rpc/session.py` / `flow_engine.py` / `ScreenPane.tsx` / `stores/*` / `lib/rpc.ts` / `windows.py` / `ios.py` / `android.py` | ✅ 全部拆分（见 §10–§14） |
| 5 个真重复模块 + 3 组契约守卫 | ✅ 已抽取/补齐（§10、§12） |
| `recognizer.py`（825） | ⏸️ 审计判定「识别器插件家族，单一职责」，不拆 |
| `flow_engine.py` 1332（`_advance`） | ⏸️ 剩余主循环分派重构风险高、需单独任务 + 分派测试；已在 §11.3 记录边界 |
| `pinyin-lite.ts`（1814） | ⏸️ 手写数据表，不拆 |
| `use-yolo-dialog.ts`（984） | ✅ 已拆（984 → 351 + `use-yolo-model/marking/session`，见 §15） |
| `ios.py`（860） | ⏸️ 控制器 + 隧道额度全局状态内聚（拆分收益低、patch 点风险高） |

---

## 15. P6 落地与最终验收（2026-10-26 第七批 / 收尾）

### 15.1 `use-yolo-dialog` 拆分

| 文件 | 行数 |
|---|---:|
| `features/device/yolo-dialog/use-yolo-dialog.ts` | **984 → 351**（只做组合 + 对外返回） |
| `yolo-dialog/use-yolo-model.ts` | 186（模型/组件状态、warmup、安装、GPU/CPU 徽标） |
| `yolo-dialog/use-yolo-marking.ts` | 357（示例框/拖拽/ROI/输入模式/实时检测轮询） |
| `yolo-dialog/use-yolo-session.ts` | 443（播放/跟随/跳帧、detail/历史装载、会话重置、保存） |

- 对外 API 零变化：`useYoloDialog` + `YoloDialogModel` 导出不变，返回对象 **93 个 key、顺序完全一致**（missing/extra 为空）；Shell/Stage/Footer 零改动；测试未改（`YoloRecognizerDialog.test.tsx` 25/25 通过）。
- 行为零变化：按原行区间搬移；两处等价整理（`componentReady/ready` 同表达式合一；会话重置改调 `resetMarking()` 避免跨 hook 改 ref），并补齐稳定 setter/ref 依赖消除 exhaustive-deps。

### 15.2 最终验收（全部门禁独立复跑）

| 门禁 | 结果 |
|---|---|
| 前端 `eslint` / `tsc` / `vitest` / `build` | **0 error / 15 warn** / 通过 / **963 passed**（122 文件） / 通过 |
| 引擎 `ruff check` / `format` / `mypy` / `pytest` | All passed / 182 files / **Success 174 files** / **1188 passed / 4 skipped** |
| Rust `clippy -D warnings` / `fmt --check` / `test` | 通过 / 通过 / **4 passed** |
| UI 冒烟 | `tauri dev` 主窗口正常：引擎已就绪、工作区/素材加载、无错误条 |

### 15.3 最终收敛状态

- 审计清单：**全部动作项已完成**（R1/R6/§11.3/大文件拆分/重复抽取/契约守卫/TDD 门禁），剩余 4 个 >800 行文件均有明确「不拆/高风险」依据（见 §14.5）。
- 规模：`git diff --stat` **170 files changed, +1814 / −21349**；7 批共新增源码 **65 个文件 / 8888 行**（拆分出的模块 + 文件头文档）。
- 行数对比（审查时 → 现在）：`rpc/session.py` 1281→404、`ScreenPane.tsx` 2049→289、`stores/session.store.ts` 1633→359、`stores/graph.store.ts` 1216→779、`stores/ui.store.ts` 902→93、`flow_engine.py` 2052→1332、`devices/windows.py` 1751→709、`devices/ios.py` 1731→860、`devices/android.py` 879→525、`lib/rpc.ts` 1179→11、`WorkspacePanel.tsx` 957→80、`FlowCanvas.tsx` 900→41、`YoloRecognizerDialog.tsx` 1408→210。
- 架构守卫（可持续）：`test_import_direction.py`（R1/R2）、ESLint R6 error、3 组契约常量断言、RPC 分域契约测试、`test_action_parity.py`（双引擎落点 parity）。
- 工作树仍未提交（7 批改动），建议按 §10–§15 分批 commit；`docs/refactor.md` 的后续方向与本轮结论一致，可在提交时更新其状态。

