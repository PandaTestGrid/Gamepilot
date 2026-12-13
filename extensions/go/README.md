# KataGo 围棋辅助（本地模型组件）

本目录是 `katago-go` 本地模型组件与 `go` 扩展的源码与打包脚本。
KataGo（MIT）以常驻子进程方式通过 JSON 分析引擎（`katago analysis`）驱动，纯 CPU（Eigen 后端），不联网。
支持 9/13/19 路方形棋盘，中国规则 / 日本规则。

## 构建前置

引擎二进制与权重不入库。把下列文件放进同一个目录（默认 `%TEMP%\go-research\engine-x`，或用 `--engine-dir` 指定）：

| 文件 | 来源 |
| --- | --- |
| `katago-avx2.exe` | [`katago-v1.16.4-eigenavx2-windows-x64.zip`](https://github.com/lightvector/KataGo/releases/download/v1.16.4/katago-v1.16.4-eigenavx2-windows-x64.zip) 里的 `katago.exe`，改名 |
| `katago-eigen.exe` | [`katago-v1.16.4-eigen-windows-x64.zip`](https://github.com/lightvector/KataGo/releases/download/v1.16.4/katago-v1.16.4-eigen-windows-x64.zip) 里的 `katago.exe`，改名（无 AVX2 的 CPU 回退） |
| 11 个 DLL（`libcrypto-3-x64` `libssl-3-x64` `libz` `libzip` `msvcp140*` `vcruntime140*`） | 同一发行包里的 DLL（两个包内容相同） |
| `g170e-b15c192-s1672170752-d466197061.bin.gz` | [katagoarchive.org](https://katagoarchive.org/g170/neuralnets/g170e-b15c192-s1672170752-d466197061.bin.gz)（37 MB） |

- 引擎选 v1.16.4：新版本（v1.17+）的 Eigen 构建与新网络需要更新的模型格式，实测 `kata1-tf2-b10c384`（模型版本 17）
  在 v1.16.4 上无法加载，在 v1.18.0 的 Eigen 上只有约 25 visits/s，太慢，所以选 g170e 小网络。
- 网络 `g170e-b15c192`：KataGo g170e 运行的 15 块 × 192 通道网络，**CC0（公有领域）**，
  见 `vendor/Networks-LICENSE.txt`（<https://katagoarchive.org/g170/LICENSE.txt>）。
  KataGo 引擎本身 MIT，见 `vendor/KataGo-LICENSE.txt`；来源说明见 `vendor/KataGo-Source.txt`。
- `analysis.cfg` 是本项目自己的引擎配置，构建时复制进组件 `engine/`。
- 组件运行时的 CPython 取自 `engine/.venv/Scripts/python.exe` 的 `base_prefix`。

## 构建

```powershell
engine/.venv/Scripts/python.exe extensions/go/build_component.py [--engine-dir <目录>]
engine/.venv/Scripts/python.exe extensions/go/build_extension.py
```

产物（`dist/`，不入库）：

- `katago-go-1.0.0-win32-x86_64.zip`：组件（精简 CPython runtime + `worker.py` + `go_katago/` +
  `engine/`〔两个 exe、DLL、`analysis.cfg`、网络〕+ 许可证 + `manifest.json`，含 sha256 清单）。
- `go-extension-1.0.0.zip`：扩展（只含 `extension.json` 与内嵌 `component.zip`）。

重复构建会先清掉 `dist/katago-go-1.0.0` staging 目录再重建。

## 组件协议（NDJSON，一行一个 JSON）

请求：`{"id": <str|int>, "model": "katago-go", "input": {...}}`，行不超过 65536 字节（19 路空盘约 0.5 KB）。
未知输入字段会被拒绝。

| input 字段 | 类型 | 默认 | 范围 |
| --- | --- | --- | --- |
| `board` | string[size] | 必填 | size ∈ {9,13,19}，正方形；`.` 空、`x` 黑、`o` 白；行 0 在上、列 0 在左 |
| `side` | string | 必填 | `black` / `white`，轮到谁 |
| `komi` | number | 7.5 | 0–15，**必须是 0.5 的倍数**（KataGo 只接受整数/半整数） |
| `rules` | string | `chinese` | `chinese` / `japanese` |
| `visits` | int | 100 | 1–5000，搜索访问数 |
| `multipv` | int | 3 | 1–5，候选数 |
| `timeout_ms` | int | 5000 | 500–60000，单步思考时间上限（作为 `maxTime`，超过 `timeout_ms+5s` 才强制终止） |

校验错误（英文短句原样进 `error`）：`board must be 9, 13 or 19 lines square`、`board may only contain '.', 'x' and 'o'`、
`invalid side`、`komi must be a number`、`komi out of range`、`komi must be a multiple of 0.5`、`unsupported rules`、
`visits must be an integer` / `visits must be between 1 and 5000`（`multipv`、`timeout_ms` 同理）、
`input.board is required`、`input.side is required`、`unknown input field: <name>`、`unsupported model; expected katago-go`。
其它异常（引擎崩溃、超时、协议错误）只写 stderr，返回 `{"id": ..., "error": "model inference failed"}`。stdout 只输出协议行。

成功响应 `{"id": ..., "result": {...}}`：

| 字段 | 说明 |
| --- | --- |
| `size` / `board` / `side` | 棋盘路数；`board`、`side` 原样回传 |
| `bestMove` | `{x, y}`（0 起，`y` 自上而下）或 `"pass"` |
| `winrate` | **黑方**胜率 0..1（不论轮到谁） |
| `scoreLead` | **黑方**领先目数（正 = 黑领先） |
| `visits` / `timeMs` / `nps` | 根节点访问数 / 本次搜索耗时 / `visits÷耗时` |
| `lines` | `[{multipv, move, visits, winrate, scoreLead, pv}]`，按引擎排序（`multipv` 从 1 起，`lines[0].move == bestMove`），`pv` 最多 8 步，元素为 `{x,y}` 或 `"pass"`；`winrate`/`scoreLead` 同样是黑方视角 |
| `engine` | `{"name": "KataGo", "network": "g170e-b15c192-s1672170752-d466197061"}` |

坐标：GTP 列字母 A..T 跳过 I，行号自下而上；`D4`（19 路）= `x=3, y=15`，即 `y = size - 行号`（`go_katago/board.py`）。

## 引擎要点（KataGo 1.16.4 实测）

- 启动参数：`katago analysis -config analysis.cfg -model <网络> -override-config numSearchThreadsPerAnalysisThread=N,numEigenThreadsPerModel=N,nnMaxBatchSize=N`，
  `N = clamp(逻辑 CPU 数 / 2, 2, 8)`（留给游戏一半 CPU）。
- 握手：发 `{"action":"query_version"}`，网络加载完成后才应答；之后同一进程复用，换棋盘大小/规则不需要重启。
- 查询：`initialStones`（只送当前盘面，`moves: []`，**没有打劫历史**）、`initialPlayer`、`rules`、`komi`、`boardXSize/YSize`、
  `maxVisits`、`analyzeTurns:[0]`、`overrideSettings:{maxTime, reportAnalysisWinratesAs:"BLACK"}`。
  响应里 `moveInfos[]`（`order` 0 为引擎选择，`move` 可能是 `pass`，对称等价着法会各占一项）与 `rootInfo`。
- 超时：先发 `{"action":"terminate","terminateId":...}`（引擎给出已有结果），再等 3 s，仍无应答就杀进程并报错。
- 引擎选择：先 `katago-avx2.exe`；握手或首次搜索前进程退出（如非法指令）就换 `katago-eigen.exe`，进程内记住。
  引擎中途死亡自动重启并重试一次。

## 测试

```powershell
engine/.venv/Scripts/python.exe -m pytest extensions/go/tests -q
engine/.venv/Scripts/python.exe -m ruff check extensions/go
```

`tests/fake_engine*.py` 是模拟 analysis 协议的假引擎（环境变量 `FAKE_MODE`/`FAKE_WINRATE`/`FAKE_LOG`），
worker 的 `GO_ENGINE` 环境变量可替换引擎（多个路径用 `os.pathsep` 分隔，按顺序回退）。
`tests/test_package_smoke.py` 在 `dist/` 两个 ZIP 都存在时解到临时目录，用包内
`runtime/python.exe -B -u worker.py` 真实运行引擎（空盘开局、9 路提子、黑白视角、13 路日本规则、限时、Eigen 回退）；
`dist/` 不存在时跳过，也可直接执行该文件得到 JSON 报告。

## 限制

- 不处理打劫历史：只送当前盘面，劫争（禁止立即回提）无法体现。
- 小网络（g170e b15c192）在大龙死活/对杀上弱于现代大网络；`visits=100`、8 线程约 0.9 s/步，默认 `timeout_ms=5000` 一般够用。
