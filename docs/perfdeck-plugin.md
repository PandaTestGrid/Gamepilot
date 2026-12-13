# PerfDeck × GamePilot：性能测试插件化方案

> PerfDeck 是 GamePilot 里的性能测试插件；采集链路复用上游 **HappyPerf**（Perforce），
> 下文提到 HappyPerf 的地方都是指那套采集代码。

> 状态：方案稿 · 2026-12-08
> 实施状态（2026-12-08）：Android 真机验证通过；iOS（macOS 宿主）与 Windows PC 进程（Windows 宿主）代码与打包已接入，尚未在真机/Windows 上验证。
> 输入：`/Users/happyelements/Perforce/happyperf/Project/ClientTools/HappyPerf/`
> 结论、架构、契约、里程碑、风险都在本文；按 §9 分期实施。

---

## 0. 结论先行

| 项 | 结论 |
|---|---|
| 插件形态 | 工具扩展（`extensions/`）：1 个固定视图面板 + 1 个本地采集组件 |
| 采集核心 | HappyPerf 现有 Python 采集链路原样复用（headless），PySide6 GUI / matplotlib 不进插件 |
| 宿主改造 | 新权限 `perf.read` / `perf.control`、新视图 `perfdeck.perf.v1`、`extension.call` 新增 `perf.*` 转发、引擎侧新增 `PerfService`；放宽「嵌套组件必须有 `model.infer`」的校验 |
| 组件协议 | 复用本地组件 NDJSON 通道；组件里所有设备操作异步化，宿主请求只做「秒级返回」 |
| 首版宿主 | macOS arm64（Android + iOS 采集）；Windows x64 在 P2 补上（再加 PC 进程采集） |
| 首版范围 | 设备/应用选择、指标勾选、实时曲线、停止导出 CSV；截图/历史/Windows 放 P2 |
| 工期（单人） | P0 3–5 天 · P1 2–3 周 · P2 2–3 周 · P3 1–2 周 |
| 最大风险 | iOS 隧道独占、Android APK 缺失、组件体积与首次启动 |

一句话：**把 HappyPerf 当成「带原生依赖的采集服务」装进 GamePilot，而不是把它的界面搬进来。**

---

## 1. GamePilot 插件机制速览（方案边界由它决定）

相关实现：
`engine/src/gamepilot/core/extensions/`（安装、权限、固定视图、SDK 分发）、
`engine/src/gamepilot/core/model_components/`（本地组件进程）、
`apps/desktop/src/features/extensions/`（面板宿主与 SDK 桥）。

### 1.1 扩展包

`extension.json` + `checksums`，可选嵌套 `component.zip`（本地组件）。安装到
`config_dir()/extensions/<id>/<version>/`，默认启用；禁用/卸载会取消在途调用。
禁止网页面板（`entry`），只接受宿主已注册的固定视图。

### 1.2 固定视图

`panel.view` 必须在 `core/extensions/views.py` 的 `HOST_PANEL_VIEWS` 里，
前端 `NativeExtensionPanel.tsx` 的 `HOST_VIEWS` 必须有同名 React 组件。
**扩展不能自带 HTML/JS，界面代码必须进 GamePilot 主包。**
这是本方案「面板代码要进主包」的直接原因，不是取舍。

### 1.3 权限

当前允许的权限只有四个：`model.infer`、`storage`、`vision.read`、`device.input`
（`core/extensions/archive.py` 里是字面量集合）。前端 SDK 有方法 → 权限白名单，
后端 `Extensions._allowed()` 会再次校验；禁用后立即拒绝。
**性能采集需要新增权限**，否则只能借用无关权限，后面很难收敛。

另一个耦合点：扩展清单带 `modelComponent` 时，安装校验强制要求 `model.infer`
（`archive.py:98`）。性能组件不是模型，需要把这条放宽为「`model.infer` 或 `perf.control`」；
若不改，只能在清单里塞一个不用的 `model.infer`，语义会越来越乱。

### 1.4 本地组件

- ZIP 包，`manifest.json` 规定 `platform/arch/runtime`；目前只支持
  `(win32, x86_64)` 与 `(darwin, arm64)`，`runtime` 只支持 `python-stdio`。
- 自带独立 CPython 运行时（`python` 字段指向可执行文件），与主程序依赖完全隔离。
- 协议：stdin/stdout NDJSON，一行一个 JSON：
  请求 `{"id", "model", "input"}` → 响应 `{"id", "result"}` 或 `{"id", "error"}`。
- 硬限制：单条消息 ≤ 1 MiB，`model.infer` 超时 100–60000 ms，同一组件串行处理；
  **超时/取消会杀掉整个组件进程**（`Worker.stop()`），所以任何一次请求都必须很快返回。

### 1.5 现有同类扩展

`douzero`、`pikafish`、`gomoku`、`go` 都是「固定视图 + 本地组件」的先例；
其中 `pikafish` 的 `build_component.py` / `build_extension.py` 可以直接作为本方案的打包模板。
`uPlot` 已在设计选型里（`docs/DESIGN.md` P6），正好用于本面板曲线。

---

## 2. HappyPerf 现状（决定改造量）

### 2.1 进程与模块

```text
HappyClient（Python 3.10+，PySide6 6.9 + matplotlib 3.10）
├─ GUI   gui/controller.py · gui/ui_main.py · gui/ui/chart_panel.py
├─ CLI   cli/launch.py（--list-devices / -c / 行内参数 / --stop / --duration / --recovery）
│        └─ SessionControl：Unix socket（macOS/Linux）或 127.0.0.1 TCP（Windows）
├─ 采集  runner/TestRunner → DeviceAdapter
│   ├─ AndroidAdapter → adb（vendored pure-python-adb）
│   │    + happyperf_daemon（arm64-v8a / armeabi-v7a，推送到 /data/local/tmp）
│   │    + happy_perf.dex + HappyPerf APK（前台服务）+ adb forward
│   ├─ IOSAdapter → pymobiledevice3（lockdown / RSD / DVT）
│   │    + HappyIOSTunnel（外部 tunneld，127.0.0.1:49151；WiFi 直连另走 49152）
│   └─ WindowsAdapter → ctypes 调 happyperf_windows.dll（PresentMon ETW / PDH）
├─ 指标  metric/：MetricDef / MetricSample / MetricRegistry（protobuf 解码）
├─ 存储  database/：每 (设备, 会话) 一个 SQLite（WAL）；截图 PNG
└─ 导出  exporters/：CSV + 截图 ZIP；reporting/：HTTP 上传（内部服务）与工具使用上报
```

已量过的事实：

- `HappyClient` 约 **2.1 万行 Python**；GUI 之外是一条完整可复用的 headless 采集链路。
- 原生/依赖体积：`deps/adb` 42 MB（三平台）、`deps/daemon` 12 MB（两 ABI）、
  `deps/tunnel` 172 MB（含 106 MB 的 Windows 单文件与 28–31 MB 的分平台版本）、
  `deps/windows/happyperf_windows.dll` 540 KB、`deps/dex/happy_perf.dex` 28 KB。
- **`deps/app` 当前不存在**：Android 采集依赖的 HappyPerf APK 需要先构建并放进去
  （`devices/android/init.py` 会检查包名与版本，缺 APK 直接抛错）。
- 采集数据统一成 `MetricSample(key, timestamp_ns, value, extra)`；
  适配器同时写内存、SQLite 和 UI 回调（`set_process_data_callback`）。
- 截图是原始像素 → 纯 Python 解码/编码 PNG（`screenshot/`，cv2 可选加速），
  因此 headless 端**不需要 numpy / OpenCV / Pillow**。
- 日志/数据库/截图目录都来自 `paths.user_writable_root()`：源码运行取 `cwd`，
  冻结包取 exe 同级目录；**采集进程启动时 `chdir` 就能把数据全部放进插件目录**，核心代码可以零改动。
- CLI 已有完整控制面：`--session-id`、`--stop <id>`、`--recovery <id>`、`run_forever`；
  会话库按 `database/<device>/<session>.db` 组织。

### 2.2 指标矩阵（首版要展示的）

| 平台 | 指标（key 示例） | 说明 |
|---|---|---|
| Android | `fps` `frame_time` `tp90_fps` `big_jank` `normal_jank` `smooth` `cpu_usage` `cpu_usage_total` `cpu_core` `cpu_freq` `power` `voltage` `current` `frame_power` `cpu_temp` `gpu_temp` `battery_temp` `gpu_frequency` `gpu_usage` `memory` `screenshot` + 动态 `gpu_counter:*` | 功耗/电压/电流/帧功耗仅 `wifi` 模式；截图仅 `usb`；GPU Counter、CPU 各核为运行时动态指标 |
| iOS | `fps` `frame_time` `tp90_fps` `big_jank` `normal_jank` `smooth` `cpu_usage` `cpu_usage_total` `gpu_usage` `footprint` `resident_memory` `power` `voltage` `current` `battery_temp` `screenshot` | 采集依赖 DVT 服务；iOS 17+ 需隧道，17 以下走 lockdown + 开发者镜像（GamePilot 自身设备能力是 17.4+，两边门槛不同） |
| Windows | `fps` `frame_time` `tp90_fps` `big_jank` `normal_jank` `smooth` `cpu_usage` `cpu_usage_total` `cpu_core` `cpu_freq` `working_set` `private_bytes` `virtual_bytes` `gpu_temperature` `gpu_utilization` `gpu_mem_utilization` `gpu_frequency` | 以 PID 为目标；无截图指标；数据依赖 ETW/PresentMon 与 PDH |

指标可用性随设备/驱动/系统版本变化，面板必须按 `metrics.list` 的真实返回渲染，
不能把矩阵写死。

### 2.3 可直接复用 / 不能直接复用

| 可直接复用 | 不能直接复用 |
|---|---|
| `devices/`（三平台适配器、初始化、采集线程） | `gui/`（PySide6 + matplotlib，完全不要） |
| `metric/`（定义、注册表、protobuf 解析） | `reporting/` 的内部上传与工具使用上报（插件里应默认关闭） |
| `database/`、`exporters/`、`screenshot/` | `cli/launch.py` 的参数/配置入口（组件里换成 op 协议） |
| `session.py`、`log.py`、`notification.py` | 冻结打包路径假设（组件用独立 CPython，不走 PyInstaller） |

---

## 3. 差距与硬约束

| # | 约束 | 影响 | 对策 |
|---|---|---|---|
| C1 | 扩展面板必须是宿主固定视图，不能带 HTML/JS | 面板代码进主包 | 新增 `perfdeck.perf.v1`，一次评审长期复用 |
| C2 | 权限集合是封闭的 | 不能借 `storage` 硬塞 | 新增 `perf.read` / `perf.control` |
| C3 | `model.infer` 单次 ≤60 s，超时杀组件进程 | 设备初始化/安装 APK 可能 1–2 分钟 | 组件内异步 job + `job.get` 轮询，单次请求秒回 |
| C4 | 单条消息 ≤1 MiB | 高清截图/大样本会超限 | 样本分批（每批 ≤2000 点）+ 截图降采样预览 |
| C5 | 组件串行处理 | 不能并发长任务 | 长任务跑组件内部线程，协议线程只收发 |
| C6 | 组件平台矩阵 `win32/x64`、`darwin/arm64` | Linux、macOS x64 不可用 | 首版 macOS arm64；Windows x64 在 P2；其余不做 |
| C7 | 组件需自带 CPython | 包体变大 | 独立 3.12 运行时；不装 Qt/matplotlib/numpy/OpenCV，预计 80–120 MB |
| C8 | 扩展自带代码被信任但不可执行 | 组件是受信任本地代码 | 安装时明示「仅安装可信来源」，沿用现有机制 |
| C9 | iOS 隧道是进程级独占资源 | 采集和 GamePilot 会话可能抢隧道 | 首版互斥；二期借宿主 RSD 地址 |
| C10 | Android 需要一个 APK | APK 缺失则无法采集功耗/GPU 等 | 把「构建 release APK」列为 P0 前置项 |

---

## 4. 目标形态

### 4.1 用户流程

1. 设置 → 扩展 → 安装 `perfdeck-extension-<ver>-<platform>.zip`（仅首次）。
2. 打开「性能测试」面板（可停靠左/右/中，或独立窗口）。
3. 选设备（Android / iPhone / 本机 PC 进程）→ 选应用包名或 PID → 选连接模式（USB / WiFi）。
4. 勾指标（树形分组；动态指标在设备初始化后补齐）。
5. 开始 → 组件初始化设备（推送 daemon、装 APK、端口映射）→ 实时曲线 + 状态。
6. 停止 → 自动导出 CSV（+ 截图 ZIP）→ 面板给出路径，可「另存到…」。
7. 历史会话列表：查看元信息、重新导出；后续版本支持曲线回看与两次会话对比。

### 4.2 面板布局（窄侧栏为单列）

```text
┌ 性能测试 ─────────────────────────────────────────────┐
│ 设备 [iPhone 15 ▾]  平台 iOS   模式 [USB ▾]           │
│ 应用 [com.xxx.game ▾]            [刷新]               │
│ 指标 ▾ FPS        [x] FPS  [x] Frame Time  [ ] TP90   │
│      ▾ CPU        [x] App CPU  [x] Total CPU          │
│      ▾ GPU        [x] GPU Usage                       │
│      ▾ 内存       [x] Footprint                       │
│      ▾ 功耗       [ ] Power（仅 WiFi）                │
│ [开始] [停止]  00:03:12  样本 192   [导出 CSV]         │
├───────────────────────────────────────────────────────┤
│ FPS                         uPlot 折线（0–120）        │
│ CPU %                       uPlot 折线（0–100）        │
│ GPU % / 内存                uPlot 折线                 │
├───────────────────────────────────────────────────────┤
│ 会话：14:32 iPhone 15 · 3m12s · 192 样本 · [导出]      │
└───────────────────────────────────────────────────────┘
```

界面只放字段名、操作名、有效状态和错误；不写用途说明（仓库硬规则）。

### 4.3 首版范围（P1）

**做**：Android/iOS 设备枚举、应用选择、指标树、实时曲线（≤4 张图）、开始/停止、
CSV 导出、错误提示与重试。

**P2 再做**：Windows 进程采集、截图 ZIP 与预览、动态指标、会话历史、WiFi 直连。

**不做**：内部服务器上传（BuildManager）、CSV 二次导入、崩溃恢复弹窗、
多设备并行采集、曲线区间选择/对比、HappyPerf GUI 双向同步、在线扩展商店。

---

## 5. 总体架构

### 5.1 进程与边界

```text
GamePilot 主进程（Tauri + React 前端）
   │  extension.call("perf.*")       ← 前端 SDK（权限白名单）
   ▼
Python 引擎（sidecar 进程）
   │  Extensions.perf() → PerfService
   │     权限校验 / 会话表 / 数据目录 / 超时与取消
   ▼  model.infer（NDJSON，1 MiB，串行）
采集组件进程（独立 CPython 3.12，自带 HappyPerf 采集代码与原生依赖）
   │  HappyPerf DeviceAdapter
   ▼
Android daemon / iOS pymobiledevice3+tunnel / Windows DLL
```

为什么不是把采集代码并进引擎：

- HappyPerf 是独立演进的项目（Perforce），原样复用比移植少一个数量级的改动；
- 组件崩溃/超时不会影响自动化主流程；
- 原生依赖（daemon、tunnel、DLL）与主程序解耦，可按扩展启停；
- 与 `pikafish`/`douzero` 的现有安装、校验、权限、卸载机制一致。

### 5.2 组件职责

- 进程启动时：`chdir` 到宿主给的数据目录，日志转 stderr，关闭工具使用上报；
- 维护 `devices`、`apps`、`processes`、`metrics` 四类只读查询；
- `session.start`：异步执行 HappyPerf 的设备初始化 + 采集启动；
- `session.poll`：从回调缓冲增量取样本/截图映射，返回游标；
- `session.stop`：异步停止、导出 CSV + 截图 ZIP；
- `sessions.*`：扫描会话库，提供历史列表与导出；
- 组件不直接与前端通信，所有结果经宿主转发。

### 5.3 引擎侧 `PerfService`

- 校验扩展已启用、权限、设备存在；同一扩展同一时刻只允许一个活动会话；
- 把 `perf.*` 方法映射为组件 op，注入 `dataDir`、超时；
- 缓存最近一次 `devices`/`metrics` 结果，避免每次开面板都重新枚举；
- 扩展禁用/卸载/引擎退出时停止组件（`MODEL_COMPONENTS.stop`），清理在途请求；
- 统一错误为中文，附加可操作建议。

### 5.4 前端面板

- `PerfDeckApp` 只做编排；状态机在 `use-perf-run.ts`（idle → preparing → running →
  stopping → done/failed）；
- `perf-client.ts` 封装 `sdk.invoke`，做参数/响应校验；
- 指标树、图表、会话栏、状态栏各自成文件，单文件控制在 300 行内；
- 轮询 1 s 一次，页签隐藏时暂停；图表保留最近 3000 点，uPlot 只重绘增量。

### 5.5 数据落盘

```text
<config_dir>/perf/                          # 引擎创建，传给组件
├─ work/cache/database/<deviceId>/<sessionId>.db    # HappyPerf 会话库（WAL）
├─ work/cache/screenshot/<deviceId>/...             # 采集截图缓存
├─ work/exports/<case>_<device>_<ts>.csv            # 停止时导出
├─ work/exports/<case>_<device>_<ts>_screenshot.zip
└─ work/log/log_<date>.txt                          # 组件 stderr 之外的落盘日志
```

会话库沿用 HappyPerf 的 `session_meta` / `samples` / `screenshot_map` 三张表，
面板的历史列表直接读 `session_meta`，不另建索引。

---

## 6. 关键设计

### 6.1 长任务与轮询（绕开 60 s / 1 MiB）

所有可能超过 2 秒的操作都变成「提交 job + 查询 job」：

- `session.start`、`session.stop`、`export` 立即返回 `jobId`；
- 组件内部线程执行真实工作，`job.get` 返回 `stage/progress/error/result`；
- 单次 `model.infer` 超时上限设为 15 秒（读取类）或 5 秒（控制类），
  避免一次慢调用把组件进程杀掉（C3）。

### 6.2 iOS 隧道共存

HappyPerf 的 USB 采集通过外部 `HappyIOSTunnel`（49151）建 RSD；
GamePilot 自己在引擎进程内建 `UserspaceRsdTunnel`，且**每进程只允许一条**。

- **首版**：同一台 iPhone 已有 GamePilot 设备会话时，拒绝开始性能测试，
  提示「请先在设备面板断开该 iPhone」。反过来，性能采集期间打开该设备会话也拒绝/断开。
- **二期**：引擎把当前 RSD 的 `tunnel-address/tunnel-port` 通过 `session.start` 传给组件，
  HappyPerf 的 direct 通道（`devices/ios/init.py:_apply_direct_tunnel`）已能消费
  `tunnel-address`/`tunnel-port`；打通后即可与 GamePilot 会话共存，并省掉
  `HappyIOSTunnel` 二进制的启动等待。
- 保底：确实无法共用时再退回「独占模式」，但 UI 必须明确说明。

### 6.3 Android adb 复用

- 组件不要用自己那份 `deps/adb` 去启动另一个 adb server：版本不一致会重启 server，
  直接打断 GamePilot 的 scrcpy 通道。
- 打包时优先复制**引擎 venv 里 adbutils 自带的 adb** 到组件 `deps/adb/`，
  保证与宿主同版本；未来可由宿主把 `adb` 绝对路径传给组件。
- 端口转发沿用 HappyPerf 的 `ensure_device_forward_port`（动态选端口），
  避开 scrcpy 占用的 localabstract/端口。

### 6.4 截图与显示

- 采集截图仍按 HappyPerf 的 1 s 间隔落盘；`session.poll` 只返回 `timestamp + shotId`。
- 面板请求 `screenshot.get` 时，组件把指定帧缩到宽 ≤480 px 再编码成 PNG，
  返回 base64，硬性截断在 256 KB 内；原图留在磁盘供导出（不引入 JPEG/Pillow 依赖）。
- 面板默认不自动播放截图（避免带宽）；只在时间轴悬停/选中时按需拉取。

### 6.5 生命周期与失败清理

| 事件 | 行为 |
|---|---|
| 用户停止 | `session.stop` → 停采集、断连、导出 → 组件保持存活（便于再测） |
| 用户关闭面板 | 不自动停会话；会话继续到显式停止（与 HappyPerf 一致），状态栏常驻 |
| 扩展禁用/卸载 | 引擎取消在途请求 → 停止采集 → 停止组件进程；不保证导出 |
| 组件崩溃/超时 | 引擎把会话标记 failed，面板显示「采集组件已退出」；设备端 daemon 可能残留，下次初始化会做版本检查 |
| 引擎退出 | 先 `session.stop`（尽力），再停组件，最后退出 |

### 6.6 历史会话

HappyPerf 的 `DatabaseManager.start_new_session` 会**删掉该设备目录下的旧库**，
即同一设备只保留最近一次。首版接受这一行为（历史列表只列现存库）；
若产品要求「保留全部历史」，二期改成按 session 分目录、不删旧库（上游小改 + 测试）。

---

## 7. 接口契约

### 7.1 扩展清单（`extension.json`）

```json
{
  "schemaVersion": 1,
  "id": "perfdeck",
  "name": "PerfDeck 性能测试",
  "version": "1.0.0",
  "permissions": ["perf.read", "perf.control", "storage"],
  "panels": [
    {
      "id": "perf",
      "title": "性能测试",
      "view": "perfdeck.perf.v1",
      "location": "center"
    }
  ],
  "commands": [
    { "id": "open-perf", "title": "打开性能测试", "panel": "perf" }
  ],
  "component": "component.zip",
  "modelComponent": "perfdeck-collector",
  "checksums": { "component.zip": "<SHA256>" }
}
```

### 7.2 组件清单（`manifest.json`）

```json
{
  "schemaVersion": 1,
  "id": "perfdeck-collector",
  "name": "HappyPerf 采集服务",
  "version": "1.0.0",
  "platform": "darwin",
  "arch": "arm64",
  "runtime": "python-stdio",
  "entry": "worker.py",
  "python": "runtime/bin/python3",
  "models": [
    { "id": "perfdeck", "name": "HappyPerf 采集服务" }
  ],
  "checksums": { "worker.py": "<SHA256>", "...": "<SHA256>" }
}
```

`models` 是组件协议的必填字段，这里只用来满足清单 schema；
实际请求固定 `"model": "perfdeck-collector"`（组件 id），按 `input.op` 分发。
Windows 版组件把 `platform/arch/python` 换成 `win32` / `x86_64` / `runtime/python.exe`，
其余字段一致。

> 安装校验注意：`archive.py` 现在要求带 `modelComponent` 的扩展同时有 `model.infer`。
> 本插件应把该校验放宽为「`model.infer` 或 `perf.control`」；在这条改完之前，
> 清单里需要临时保留 `model.infer` 才能安装成功。
>
> 长期看，组件协议本质是「本地受信服务进程」，`model.infer` 只是其中一种用法。
> 如果后续出现第二个非模型组件，建议引入通用的 `component.call` RPC + `component.run`
> 权限，把 `model.infer` 降级为 `component.call(model=...)` 的薄封装；本方案不在这里
> 一次性重启抽象，避免改动面过大。

### 7.3 组件 ops

请求：`{"id": 1, "model": "perfdeck-collector", "input": {"op": "...", ...}}`
成功：`{"id": 1, "result": {...}}`；失败：`{"id": 1, "error": "中文说明"}`

| op | 请求要点 | 结果 | 说明 |
|---|---|---|---|
| `hello` | `{dataDir}` | `{version, platforms, assets:{daemon,dex,apk,dll,tunnel}}` | 组件启动后的第一件事：设目录、报能力 |
| `devices.list` | `{platforms?}` | `{devices:[{id, platform, name, model, connected, mode}]}` | 枚举 Android/iOS/Windows |
| `apps.list` | `{deviceId}` | `{apps:[{id, name}]}` | Android/iOS 包名；列表可能较慢，设 10 s 超时 |
| `processes.list` | `{}` | `{processes:[{pid, name, title?}]}` | 仅 Windows |
| `metrics.list` | `{platform, mode}` | `{metrics:[{key,label,unit,group,csvColumn,chart,default,modes}]}` | 静态指标；动态指标由 `session.start` 阶段补齐 |
| `session.start` | `{deviceId, platform, mode, package?, pid?, metrics[], options{screenshotInterval?}}` | `{jobId}` | 异步：初始化设备 + 开始采集 |
| `job.get` | `{jobId}` | `{state:"queued|running|done|failed|cancelled", stage, progress, error?, sessionId?, result?}` | 轮询 |
| `job.cancel` | `{jobId}` | `{cancelled:true}` | 取消初始化/导出 |
| `session.poll` | `{sessionId, cursor}` | `{cursor, running, samples:[{key,ts,value,extra?}], screenshots:[{ts,shotId}], error?}` | 每批 ≤2000 点 |
| `session.stop` | `{sessionId}` | `{jobId}` | 停采集 + 导出 |
| `sessions.list` | `{}` | `{sessions:[{id, deviceId, caseName, platform, mode, startedAt, endedAt, status, sampleCount}]}` | 读会话库 |
| `sessions.get` | `{sessionId}` | 同 `sessions.list` 项 + `metrics[]` | 历史详情 |
| `export` | `{sessionId, dir, name}` | `{csvPath, zipPath?}` | 另存到用户目录 |
| `screenshots.get` | `{sessionId, ts, maxWidth?}` | `{mime, dataBase64, width, height}` | ≤256 KB |
| `shutdown` | `{}` | `{ok:true}` | 停止组件前的礼貌退出 |

实现细节：

- `session.start` 内部用 `TestRunner.start_test()`（初始化 + `start_collection`），
  把 adapter 存进会话表；`session.stop` 用 `TestRunner.stop_test(adapter)`；
- 样本获取用 `adapter.set_process_data_callback(...)` 写入组件自有缓冲，
  不读不断增长的 `_collected_samples`；同时保留 HappyPerf 自己的 SQLite 落盘；
- 截图映射用 `set_screenshot_ui_callback` 捕获，也可从 `screenshot_map` 表补；
- `stdout` 只写协议行；HappyPerf 的 `log()` 通过 `set_logger` 重定向到 stderr。

### 7.4 宿主 `perf.*` 方法

前端通过 `gamepilot.invoke("perf.xxx", ...)` 调用；SDK 白名单里登记方法与权限：

| 方法 | 权限 | 超时 | 说明 |
|---|---|---|---|
| `perf.capabilities` | `perf.read` | 15 s | 组件版本、平台、原生资产是否齐 |
| `perf.devices` | `perf.read` | 15 s | 设备列表 |
| `perf.apps` | `perf.read` | 20 s | 应用列表 |
| `perf.processes` | `perf.read` | 20 s | Windows 进程列表 |
| `perf.metrics` | `perf.read` | 15 s | 指标定义 |
| `perf.start` | `perf.control` | 15 s | 返回 jobId |
| `perf.job` | `perf.read` | 10 s | job 状态 |
| `perf.cancel` | `perf.control` | 10 s | 取消 job |
| `perf.poll` | `perf.read` | 15 s | 增量样本 |
| `perf.stop` | `perf.control` | 15 s | 返回 jobId |
| `perf.sessions` | `perf.read` | 15 s | 历史列表 |
| `perf.export` | `perf.control` | 20 s | 另存 |
| `perf.screenshot` | `perf.read` | 15 s | 降采样预览 |

引擎侧映射示意：

```python
# core/extensions/perf.py（新增）
_READ = {"perf.capabilities", "perf.devices", "perf.apps", "perf.processes",
         "perf.metrics", "perf.job", "perf.poll", "perf.sessions", "perf.screenshot"}
_CONTROL = {"perf.start", "perf.cancel", "perf.stop", "perf.export"}

def call(self, ident, method, payload, cancel):
    permission = "perf.control" if method in _CONTROL else "perf.read"
    self._allowed(ident, permission)
    ...  # 会话互斥、设备校验、dataDir 注入、映射到组件 op
```

### 7.5 调用样例

```javascript
// 面板启动
await sdk.invoke('perf.capabilities', {});

// 开始采集
const { jobId } = await sdk.invoke('perf.start', {
  deviceId: '00008110-001A2D...',
  platform: 'ios',
  mode: 'usb',
  package: 'com.happyelements.game',
  metrics: ['fps', 'cpu_usage', 'gpu_usage', 'footprint'],
  options: { screenshotInterval: 1 },
});

// 轮询 job → 拿到 sessionId 后轮询样本
const { sessionId } = await waitJob(jobId);
const batch = await sdk.invoke('perf.poll', { sessionId, cursor: 0 });
// batch.samples = [{key:'fps', ts:1735900000123456789, value:59.8}, ...]

// 停止并导出
const stop = await sdk.invoke('perf.stop', { sessionId });
const { result } = await waitJob(stop.jobId);
// result.csvPath / result.zipPath
```

---

## 8. 打包与构建

### 8.1 组件内容

```text
component.zip
├─ worker.py                       # NDJSON 协议线程 + op 分发
├─ perfdeck_collector/            # 组件胶水（非上游代码）
│   ├─ service.py                  # 会话表、互斥、数据目录
│   ├─ jobs.py                     # 后台 job
│   ├─ ops_devices.py              # devices/apps/processes/metrics
│   ├─ ops_session.py              # start/poll/stop/export
│   └─ upstream.py                 # sys.path/logger/chdir 适配
├─ client/                         # HappyClient 的 headless 子集（原样拷贝）
│   ├─ config/ devices/ metric/ screenshot/ exporters/ database/ protobuf/
│   ├─ libs/pure-python-adb/
│   ├─ paths.py session.py log.py notification.py reporting/ protocol_util.py
│   └─ deps/                       # 原生资产（HappyPerf 按 paths.project_root()/deps 查找）
│       ├─ adb/                    # 与引擎同版本的 adb
│       ├─ daemon/{arm64-v8a,armeabi-v7a}/happyperf_daemon + start 脚本
│       ├─ dex/happy_perf.dex
│       ├─ app/happyperf.apk        # 需先构建 release APK
│       ├─ tunnel/<os>/HappyIOSTunnel   # iOS USB 采集
│       └─ windows/happyperf_windows.dll
├─ runtime/                        # 独立 CPython 3.12 + protobuf + pymobiledevice3
└─ manifest.json
```

体积预算（压缩后，目标 ≤120 MB）：

| 部分 | 估算 |
|---|---|
| CPython 运行时 | 12–18 MB |
| protobuf + pymobiledevice3 + 依赖 | 25–35 MB |
| iOS tunnel 二进制（单平台） | 28–31 MB |
| daemon + dex + APK | 10–20 MB |
| Windows DLL | <1 MB |

不装 Qt、matplotlib、numpy、OpenCV、Pillow（采集核心不需要；截图有纯 Python 路径）。

### 8.2 构建流程

在 GamePilot 仓库新增 `extensions/perfdeck/`（镜像 `pikafish` 的结构）：

```text
extensions/perfdeck/
├─ README.md
├─ UPSTREAM.md                 # 固定 Perforce changelist / 版本
├─ build_component.py          # 复制 HappyClient 子集 + 原生资产 + 运行时 → component.zip
├─ build_extension.py          # 打 extension.json + component.zip → perfdeck-extension-*.zip
├─ worker.py
├─ perfdeck_collector/
└─ tests/                      # fake upstream + 包冒烟
```

构建前置（文档里写死，避免「在我机器上能跑」）：

1. `--happyperf-dir` 指向 Perforce 的 `HappyPerf/HappyClient`；
2. `--python-exe` 指向 Python 3.12（独立于引擎 3.14）；
3. `--apk` 指向构建好的 HappyPerf release APK；
4. `--tunnel` 指向对应平台的 `HappyIOSTunnel`；
5. adb 默认从引擎 venv 的 adbutils 复制，保证版本一致。

构建脚本只做复制、校验、写 manifest、算 checksum，不修改上游源码；
`UPSTREAM.md` 记录来源与适配点，升级时先跑组件冒烟测试。

### 8.3 版本与上游同步

- 扩展版本与组件版本同步（`1.0.0`），`UPSTREAM.md` 记录 Perforce 变更号；
- 升级步骤：拉新代码 → 跑 HappyClient 现有 CLI 冒烟（`--list-devices`、1 分钟采集）→
  重建组件 → 跑 `tests/test_package_smoke.py`（真实组件进程 + fake 设备层）→ 真机三端抽测；
- 上游若改了 `devices/` 接口，组件侧的适配代码是最小收敛点。

---

## 9. 里程碑

### P0 · 技术验证（3–5 天）

目标：证明「HappyPerf 采集能在无 GUI、被宿主拉起、数据可增量读取」这条链路成立。

- 用 `HappyPerfCLI`（或源码 `main_cli.py`）在临时 `cwd` 跑 60 秒 Android 采集；
- 轮询 `cache/database/<device>/<session>.db`，确认样本/截图映射实时可见；
- 用 `--stop <session>` 停止并确认 CSV + ZIP 产出；
- 用独立 CPython 3.12 装一遍 headless 依赖（`protobuf` + `pymobiledevice3`），
  跑通 iOS 采集与 `pymobiledevice3`/tunnel 版本组合，确定要钉的版本；
- 记录：首次初始化耗时、样本速率、截图解码 CPU 占用、包大小基线。

验收：一台 Android 真机跑通「启动 → 轮询出曲线数据 → 停止 → CSV 可打开」；
iOS 真机用同样的 headless 入口跑通一次（失败也要留下具体卡点）；
Windows 进程采集在 P2 的 Windows 构建机上补验。

### P1 · MVP（2–3 周）

- 组件：`hello/devices/metrics/session.start|poll|stop/job`，macOS arm64 宿主上的 Android + iOS；
- 宿主：权限、视图、`PerfService`、`perf.*` 分发与错误映射；
- 面板：设备/应用选择、指标树、两张曲线、开始/停止、CSV 导出；
- 测试：组件冒烟（fake adapter）、引擎权限/会话互斥单测、面板状态机测试；
- 文档：扩展安装说明、限制（Windows/截图/历史暂不支持）。

验收：macOS 宿主上，Android 与 iOS 各完成一次 5 分钟采集并导出 CSV；
禁用扩展后在途调用被取消、面板报「扩展已禁用」。

### P2 · 三端补全（2–3 周）

- Windows x64 宿主：组件构建、PC 进程选择与采集（DLL/ETW）；
- iOS **无线连接属于平台设备层**（配对/IP/隧道由平台负责）；插件只做 USB 采集，等平台把已连接会话交给插件后再接 WiFi；
- iOS USB 断线重连（隧道停放），USB 已在 P1；
- 截图预览与时间轴；动态指标（GPU Counter、CPU 各核）；
- 会话历史列表 + 重新导出；
- 组件包体、启动时间、日志落盘与错误分类收敛。

验收：macOS（Android/iOS）与 Windows（Android/iOS/PC 进程）各完成一次 ≥10 分钟采集；
iOS 与 GamePilot 设备会话的互斥提示正确；断线/拔线/组件崩溃三类失败都有可读错误与恢复路径。

### P3 · 平台联动（1–2 周）

- 工作流增加「性能测试」步骤：运行中开始采集、结束停止并产出 CSV；
- 阈值断言（如 P90 FPS ≥ 30、平均 CPU ≤ 60%），失败写运行日志；
- 结果按项目/工作流归档，供回归对比；
- 评估是否需要多设备并行。

验收：一条工作流跑完自动产出性能 CSV 与通过/失败结论。

---

## 10. 备选方案与取舍

| 方案 | 做法 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| **A. 扩展 + 独立组件（推荐）** | 本文 | 上游零改动、隔离、可启停、符合平台插件模型 | 包体 80–120 MB、双运行时、iOS 首版互斥 | 采用 |
| B. 引擎内嵌采集核心 | 把 `devices/metric/database` 移植进 `engine/src/gamepilot/perf/` | 包体小、可复用宿主隧道与设备层、数据流最短 | 移植量大、引擎稳定性风险、独立发版困难 | 若组件体积/启动不可接受再切换 |
| C. 只做拉起 + CSV 导入 | 面板按钮启动 HappyPerf GUI/CLI，结束后导入 CSV | 1–2 天可交付 | 无实时数据、双窗口、无插件价值 | 仅作 P0 前临时手段 |
| D. 扩展自带 HTML 界面 | 旧网页面板 | 改动看似最小 | 平台已明确禁止并拒绝安装 | 不可行 |

切换条件：

- 若 P0 测得组件首启 >8 s 或包体 >200 MB，且短期内压不下来 → 评估 B；
- 若 iOS 互斥在真实使用中不可接受，且宿主隧道共享做不通 → B 的 iOS 部分优先；
- 若只需要「跑完拿 CSV」而不需要实时曲线 → C 足够。

---

## 11. 风险与待确认

### 11.1 风险

| # | 风险 | 概率/影响 | 缓解 |
|---|---|---|---|
| R1 | iOS 隧道与 GamePilot 会话互斥，体验断裂 | 高/中 | P2 借宿主 RSD 地址；首版明确提示 |
| R2 | HappyPerf APK 缺失或版本不匹配，Android 采集起不来 | 高/高 | P0 先构建 release APK；组件 `hello` 报告资产是否齐全 |
| R3 | 组件包体/首启时间超预期 | 中/中 | 裁剪运行时与依赖；按平台拆分；后续可做按需下载 |
| R4 | 设备初始化（装 APK、等拔 USB）被 60 s 超时杀掉 | 中/高 | 异步 job；单次请求 5–15 s；UI 显示阶段 |
| R5 | adb 版本不一致重启 server，打断 scrcpy | 中/高 | 统一 adb 二进制；固定端口策略；真机回归 |
| R6 | 上游 HappyPerf 改动破坏组件适配 | 中/中 | 固定变更号；fake adapter 冒烟；升级清单 |
| R7 | Windows 采集受反作弊/权限/系统版本限制 | 中/中 | 文档写明前置；错误提示可操作；不承诺所有游戏 |
| R8 | 1 MiB 消息限制 | 低/中 | 分批样本 + 截图降采样；超限即报错而不是静默截断 |
| R9 | 会话历史被上游「新会话删旧库」清空 | 高/低 | 首版接受并在界面说明；二期改保留 |
| R10 | 权限新增影响既有扩展清单校验 | 低/低 | 权限集合向后兼容；补清单/权限测试 |
| R11 | 「带组件必须有 `model.infer`」的校验没改，清单装不上 | 高/低 | P1 一并放宽校验；临时保留 `model.infer` 的兜底写进文档 |

### 11.2 需要拍板

1. **首版宿主平台**：macOS arm64 先行（本文默认，覆盖手游戏），还是 Windows x64 先行（多 PC 进程采集）？
2. **是否坚持「可安装/可禁用」的扩展形态**：若是，按本文；若只要能用的内置面板，
   P1 可以省掉扩展安装与权限改造（但后续第三方化要返工）。
3. **APK 由谁产出**：现有 Perforce 里能否直接拿到 release APK，还是需要在 CI 里构建？
4. **数据去向**：只落本地 CSV，还是要接回原 `PerformanceHttpUploader` 的内部服务
   （需要服务端地址、鉴权与字段契约）？
5. **iOS 首版策略**：接受「与 GamePilot 会话互斥」，还是必须一期就共用隧道？
6. **是否要 P3 的工作流联动**：这决定「性能测试」是独立工具还是回归流水线的一环。

---

## 12. 代码落点

### 12.1 GamePilot

| 文件 | 改动 |
|---|---|
| `engine/src/gamepilot/core/extensions/archive.py` | 权限集合新增 `perf.read` / `perf.control`；嵌套组件校验放宽为 `model.infer` 或 `perf.control` |
| `engine/src/gamepilot/core/extensions/views.py` | 新增 `perfdeck.perf.v1` |
| `engine/src/gamepilot/core/extensions/manager.py` | 新增 `perf()` 入口与权限校验 |
| `engine/src/gamepilot/core/extensions/perf.py` | 新增 `PerfService`：会话表、互斥、op 映射、数据目录 |
| `engine/src/gamepilot/rpc/extensions.py` | `extension.call` 分发 `perf.*`；超时/大小约束 |
| `apps/desktop/src/features/extensions/NativeExtensionPanel.tsx` | 注册 `perfdeck.perf.v1` 与所需权限 |
| `apps/desktop/src/features/extensions/host-extension-sdk.ts` | `METHODS` 增加 `perf.*` |
| `apps/desktop/src/features/perfdeck-extension/` | 新增面板（`PerfDeckApp` / `use-perf-run` / `perf-client` / 指标树 / 图表 / 会话栏 / 类型） |
| `extensions/perfdeck/` | 新增组件源码、打包脚本、README、UPSTREAM |
| `docs/tool-extensions.md` | 补权限、视图、示例 |
| `docs/happyperf-plugin.md` | 本文 |

### 12.2 组件侧（`extensions/perfdeck/`）

- `worker.py`：NDJSON 协议、op 分发、stdout 纪律；
- `perfdeck_collector/`：会话/job/设备/导出/上游适配；
- `tests/`：fake upstream（不接真机）、协议边界、包冒烟；
- `build_component.py` / `build_extension.py`：复制、校验、manifest、checksum。

### 12.3 测试

- 引擎：权限拒绝、禁用取消、会话互斥、并发限制、超时映射；
- 面板：状态机（准备失败/运行中断/停止失败）、指标树勾选、导出路径；
- 组件：ops 协议、job 生命周期、样本游标、截图体积上限；
- 包：安装/启用/禁用/卸载、checksum 篡改拒绝；
- 真机矩阵：Android 12/13/14（arm64 + 一台 v7）、iOS 17+（含 17.4+ 一台）、Windows 10/11 各一。

---

## 13. 验收清单（DoD）

- [ ] 扩展 ZIP 能在设置 → 扩展安装、启用、禁用、卸载；禁用后所有 `perf.*` 立即拒绝；
- [ ] 面板能列出三端真实设备（Android/iOS/Windows 进程），不出现写死的设备；
- [ ] Android/iOS/Windows 各完成一次 ≥5 分钟采集，曲线连续、停止后 CSV 与截图 ZIP 可打开；
- [ ] 初始化、停止、导出都有阶段反馈；失败有中文原因与下一步建议；
- [ ] 组件不会被一次慢请求杀掉（所有 op 秒回，长任务走 job）；
- [ ] 组件包体与首启时间在预算内（≤120 MB、首启 ≤5 s）；
- [ ] iOS 与 GamePilot 设备会话的互斥行为可预测、有提示；
- [ ] 前端 `typecheck` / `lint` / `vitest`、引擎 `ruff` / `mypy` / `pytest` 全绿；
- [ ] 真机验证有记录（不是「测试通过」代替「界面已验证」）；
- [ ] 文档更新：安装、限制、故障排查、上游升级步骤。

---

## 14. 已落地（Android，2026-12-08）

| 层 | 产物 |
|---|---|
| 组件 | `extensions/perfdeck/worker.py`、`perfdeck_collector/`（upstream 引导、job、会话、perf ops） |
| 打包 | `build_component.py` / `build_extension.py`；产物 `dist/perfdeck-extension-1.0.0-darwin-arm64.zip`（约 57 MB） |
| 宿主 | `perf.read` / `perf.control`、`perfdeck.perf.v1`、`core/extensions/perf.py`、`extension.call` 分发、组件权限校验放宽 |
| 面板 | `apps/desktop/src/features/perfdeck-extension/`（设备/模式/包名、指标树、uPlot 曲线、历史、导出） |
| 测试 | 引擎 `tests/extensions/test_perf.py`；前端 `perf-client` / `PerfMetricTree` / `PerfDeckApp` / `NativeExtensionPanel.happyperf` |

已落地：三端设备枚举、平台/模式切换、iOS 指标与采集、Windows 进程列表与 PID 采集、
“开始/停止”移到面板左上角；iOS 组件内置 `pymobiledevice3` 与 macOS tunnel，
Windows 组件需在 Windows 上构建并带 `happyperf_windows.dll`。

真机验证（Android）：Samsung SM-S9480（序列号 `R5GL50J3P9J`，WiFi adb），
`perf.devices → perf.apps（473）→ perf.metrics（21）→ perf.start → perf.poll → perf.stop → perf.export`
全部通过；CSV 含元信息与 1 s 采样，30 秒会话导出 126 个样本。APK 安装、daemon 推送、
端口映射与采集线程均由组件自动完成。

尚未验证：面板在 Tauri 桌面窗口里的实际视觉/交互（只做了构建、lint、单测）；
iOS/Windows；截图预览；历史会话的曲线回看。
