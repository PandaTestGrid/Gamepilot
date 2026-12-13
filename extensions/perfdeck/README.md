# PerfDeck 性能测试扩展

> 采集链路基于上游 **HappyPerf**（Perforce `ClientTools/HappyPerf`），界面与打包名称为 PerfDeck。

把 HappyPerf 的 Android / iOS / Windows(PC 进程) 采集链路装进 GamePilot：
固定视图面板 + 本地采集组件（独立 CPython）。上游 `HappyClient` 源码不改，组件通过
`sys.path` 复用其 `devices/`、`metric/`、`database/`、`exporters/`、`screenshot/`。

平台取决于宿主：
- macOS 宿主：Android + iOS（iOS 需要 `pymobiledevice3` 与 `deps/tunnel/darwin/HappyIOSTunnel`）
- Windows 宿主：Android + iOS + PC 进程（PC 用 `deps/windows/happyperf_windows.dll`，PresentMon/PDH）

## 目录

```text
worker.py                 # NDJSON 协议入口（stdin 请求 / stdout 响应）
perfdeck_collector/      # 组件胶水：upstream 引导、job、会话、perf ops
build_component.py        # HappyClient 子集 + 原生资产 + 运行时 → component.zip
build_extension.py        # extension.json + component.zip → perfdeck-extension-*.zip
.dev/                     # 本机开发用（不入库）：client 副本、数据目录、冒烟脚本
```

## 依赖

- 独立 CPython 3.12（不是 venv），例如：

  ```bash
  UV_CACHE_DIR=$PWD/.cache/uv UV_PYTHON_INSTALL_DIR=$PWD/.cache/python uv python install 3.12
  ```

- 安装 collector 依赖到该运行时：

  ```bash
  PY=$PWD/.cache/python/cpython-3.12-macos-aarch64-none/bin/python3.12
  SP=$PWD/.cache/python/cpython-3.12-macos-aarch64-none/lib/python3.12/site-packages
  uv pip install --python "$PY" --target "$SP" -r extensions/perfdeck/requirements.txt
  ```

- 原生资产来自 Perforce 的 `HappyPerf/HappyClient/deps`：`daemon`、`dex`、`app/happyperf.apk`、
  `tunnel/<os>/HappyIOSTunnel`、`windows/happyperf_windows.dll`。APK 缺失时 Android 采集无法启动；
  iOS 缺 tunnel 时只能列设备、不能初始化。

## 构建

```bash
# 组件（README 里的 PY 指向独立运行时）
python build_component.py \
  --client-dir /path/to/HappyPerf/HappyClient \
  --runtime-python "$PY" \
  --adb /opt/homebrew/bin/adb

python build_extension.py
```

产物：`dist/perfdeck-extension-<version>-<platform>-<arch>.zip`，从 GamePilot
「设置 → 扩展 → 安装 ZIP」安装，或直接把 ZIP 拖进扩展管理面板。

## 组件协议

请求：`{"id": 1, "model": "perfdeck-collector", "input": {"op": "...", ...}}`
成功：`{"id": 1, "result": {...}}`；失败：`{"id": 1, "error": "..."}`

| op | 说明 |
|---|---|
| `hello` | 设置数据目录、报告原生资产；宿主每次进程生命周期只发一次 |
| `devices.list` / `apps.list` / `metrics.list` | 只读查询 |
| `session.start` | 异步初始化设备并开始采集，返回 `jobId` |
| `job.get` / `job.cancel` | 轮询 / 取消 |
| `session.poll` | 增量样本 + 截图映射 |
| `session.stop` | 异步停止并导出 CSV（+ 截图 ZIP） |
| `sessions.list` | 读 SQLite 历史 |
| `export` | 另存到用户选择的目录 |
| `shutdown` | 停止组件前的礼貌退出 |

约束：单次 op 必须秒级返回；初始化/安装 APK 等长任务走 job 线程，否则宿主会在
`model.infer` 超时时杀掉整个组件进程。

## 本机开发验证

```bash
# 直接跑组件（不走 GamePilot）
extensions/perfdeck/.venv/bin/python extensions/perfdeck/.dev/smoke.py

# 走真实引擎路径：安装扩展、启动组件、采 5 秒、导出
engine/.venv/bin/python extensions/perfdeck/.dev/host_check.py
```

`.dev/client` 是 `HappyClient` 的只读副本，只额外放了可执行的 `deps/adb/darwin/adb`
（Perforce 里的 adb 没有执行位）。

## 当前限制

- iOS（macOS 宿主）优先借用系统 remoted 已有的隧道：与平台画面共用、互不抢占，USB / 无线由系统决定；
  拿不到时退回用户态隧道。插件不做配对或 IP 探测。macOS 宿主不提供 PC 进程采集。
- iOS 与 GamePilot 自己的 iPhone 会话共用隧道时可能冲突；当前没有自动互斥处理。
- 截图预览尚未接入面板（采集仍按间隔落盘，停止时打进 ZIP）。
- 同一设备只保留最近一次会话库（上游 `DatabaseManager` 的行为）。
- 组件按宿主平台构建（macOS arm64 / Windows x64），不跨平台。
