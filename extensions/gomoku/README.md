# Rapfi 五子棋辅助（本地模型组件）

本目录是 `rapfi-gomoku` 本地模型组件与 `gomoku` 扩展的源码与打包脚本。
Rapfi（GPLv3 五子棋/连珠引擎）以子进程方式通过 Piskvork/Yixin 协议驱动，不联网。
目前只支持自由五子棋（`rule: "freestyle"`），15×15。

## 构建前置

1. 下载 Rapfi 发行包 [`Rapfi-engine.7z`](https://github.com/dhbloo/rapfi/releases/tag/250615)
   （Rapfi 0.43.01）并解压。按平台取引擎：

   | 平台 | 引擎文件 | 组件内文件名 |
   | --- | --- | --- |
   | Windows x86_64 | `pbrain-rapfi-windows-avx2.exe`、`pbrain-rapfi-windows-sse.exe` | 同名 |
   | macOS Apple Silicon | `pbrain-rapfi-macos-apple-silicon` | `engine/pbrain-rapfi` |

   另需 `mix9svqfreestyle_bsmix.bin.lz4`。默认目录 `%TEMP%\gomoku-research\engine-x`，
   也可用 `--engine-dir` 指定。引擎二进制与权重不入库。
2. `vendor/` 里是入库的许可证与来源说明：`Copying.txt`（GPLv3）、`AUTHORS`、
   `Networks-LICENSE.txt`（权重仓库 CC0）、`Rapfi-Source.txt`。
3. `config.toml` 是精简后的引擎配置（只加载自由五子棋权重，2 线程，64 MB 置换表），
   构建时复制进组件的 `engine/`。
4. 组件运行时取自构建用 Python 的 `base_prefix`：Windows 是精简的 `python.exe` + DLL；
   macOS 是可重定位的 python-build-standalone（`runtime/bin/python3` + dylibs）。

## 构建

```powershell
# Windows
engine/.venv/Scripts/python.exe extensions/gomoku/build_component.py --engine-dir extensions/gomoku/vendor
engine/.venv/Scripts/python.exe extensions/gomoku/build_extension.py
```

```bash
# macOS Apple Silicon
engine/.venv/bin/python extensions/gomoku/build_component.py \
  --engine-dir extensions/gomoku/vendor --platform darwin --arch arm64
engine/.venv/bin/python extensions/gomoku/build_extension.py \
  --component extensions/gomoku/dist/rapfi-gomoku-1.0.0-darwin-arm64.zip \
  --out extensions/gomoku/dist/gomoku-extension-1.0.0-macos-arm64.zip
```

产物（`dist/`，不入库）：

- `rapfi-gomoku-1.0.0-<platform>-<arch>.zip`：组件（精简 CPython runtime + `worker.py` +
  `gomoku_rapfi/` + `engine/`〔平台引擎、`config.toml`、权重〕+ 许可证 + `manifest.json`）。
- `gomoku-extension-1.0.0[-macos-arm64].zip`：扩展（只含 `extension.json` 与内嵌 `component.zip`）。

重复构建会先清掉 `dist/rapfi-gomoku-1.0.0` staging 目录再重建。

## 组件协议（NDJSON，一行一个 JSON）

请求：`{"id": <str|int>, "model": "rapfi-gomoku", "input": {...}}`，行不超过 65536 字节。
未知输入字段会被拒绝。

| input 字段 | 类型 | 默认 | 范围 |
| --- | --- | --- | --- |
| `board` | string[15] | 必填 | 15 行 × 15 列，`.` 空、`x` 黑、`o` 白；行 0 在上、列 0 在左 |
| `side` | string | 必填 | `black` / `white`，轮到谁下 |
| `depth` | int | 16 | 4–40 |
| `multipv` | int | 3 | 1–5 |
| `timeout_ms` | int | 3000 | 500–60000，单步思考时间上限 |
| `rule` | string | `freestyle` | 其它值报 `unsupported rule` |

局面校验：`|x−o| ≤ 1`（否则 `stone counts are invalid`）；`x==o` 必须黑走、`x==o+1` 必须白走
（否则 `side does not match stone counts`）；已有五连（含长连）或棋盘已满报 `game is already over`。

成功响应：`{"id": ..., "result": {...}}`，`result` 字段：

| 字段 | 说明 |
| --- | --- |
| `board` / `side` | 原样回传 |
| `bestMove` | `{x, y}`，0 起，`x` 列、`y` 行（自上而下） |
| `depth` / `seldepth` | 最佳线的搜索深度 / 选择性深度（无需搜索的局面为 0） |
| `nodes` / `nps` / `timeMs` | 引擎统计（引擎只输出 `398K` 这类取整值，所以 `nodes`/`nps` 是近似值） |
| `score` | `{"type": "cp"\|"mate", "value": int}`，轮到下棋一方的视角 |
| `lines` | 每路 `{multipv, depth, seldepth, score, pv}`，`multipv` 从 1 起按分数降序，`pv` 最多 8 步，`lines[0].pv[0] == bestMove` |
| `engine` | `{"name": "Rapfi"}` |

`score`：`cp` 为 Rapfi 内部评估值（正数该方占优）；`mate` 的 `value` 以该方自己的步数计，
正数＝该方 N 步杀，负数＝N 步后被杀（Rapfi 输出 `+M3`/`-M2` 是半步数：`+M3`→2，`-M2`→−1）。

可预期的输入错误返回 `{"id": ..., "error": "<message>"}`；未知异常（引擎崩溃、超时、协议错误）
只写 stderr 并返回 `{"id": ..., "error": "model inference failed"}`。stdout 只输出协议行。

## 引擎协议要点（Rapfi 0.43.01 实测）

- 每次分析：`ABOUT` 同步（Rapfi 在吐出着法后极短时间内会丢弃命令，没回应就重发）→ `START 15` → `OK`
  → `INFO rule 0` / `INFO timeout_turn` / `INFO max_depth` → `YXBOARD`、`x,y,1|2` 行、`DONE`
  （只摆子不思考）→ `YXNBEST n`（n 条候选）。`1` 表示轮到下棋的一方，`2` 表示对方；
  摆子顺序交替且以对方的子结尾，避免引擎插入 PASS。
- 候选：`n>1` 时每个迭代先输出 `(k) <eval> | <depth>-<seldepth> | <pv>`，再输出最佳线
  `Depth d-sd | Eval e | Time t | pv`，最后 `Speed s | Depth d-sd | Eval e | Node n | Time t` 和 `x,y`。
  `(k)` 行是排序前的顺序，所以按最终着法和分数重新排序。
- 坐标：PV 用「列字母＋数字」，`I8` ↔ x=8, y=7。
- 空盘和一步取胜等平凡局面只回 `x,y`，没有分析行；此时 `score` 取 `mate 1`（落子成五）或 `cp 0`，`lines` 只有一路。
- 其它只剩被迫着法的局面，`lines` 可能少于 `multipv`。

## 引擎进程

组件优先启动 `pbrain-rapfi-windows-avx2.exe`；握手（`START 15` 等 `OK`）或首次搜索前进程退出
（CPU 不支持 AVX2 会以非法指令崩溃）就换 `pbrain-rapfi-windows-sse.exe`，并在本进程内记住。
引擎的工作目录是组件的 `engine/`（从当前目录找 `config.toml` 和权重）。
引擎中途死亡会自动重启并重试一次；搜索超过 `timeout_ms + 5s` 先发 `STOP`，再等 2 s，仍无响应就杀进程并报错。

## 测试

```powershell
engine/.venv/Scripts/python.exe -m pytest extensions/gomoku/tests -q
```

`tests/fake_engine*.py` 是模拟 Rapfi 输出格式的假引擎（环境变量 `FAKE_MODE`/`FAKE_EVAL`/`FAKE_LOG`），
worker 的 `GOMOKU_ENGINE` 环境变量可替换引擎（多个路径用 `os.pathsep` 分隔，按顺序回退）。
`tests/test_package_smoke.py` 在 `dist/` 两个 ZIP 都存在时解到临时目录，用包内
`runtime/python.exe -B -u worker.py` 真实运行引擎（空盘、冲四/活四成五、必堵、SSE 回退）；
`dist/` 不存在时跳过，也可直接执行该文件得到 JSON 报告。

## 许可证

Rapfi 以 GPLv3 发布，权重以 CC0 发布：组件随包附 `Copying.txt`、`AUTHORS`、`Networks-LICENSE.txt`
与 `Rapfi-Source.txt`（源码位置）。本目录打包的是 Rapfi 官方发行版二进制，未作修改。
