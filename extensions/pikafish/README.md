# Pikafish 中国象棋辅助（本地模型组件）

本目录是 `pikafish-uci` 本地模型组件与 `pikafish` 扩展的源码与打包脚本。
Pikafish 以子进程方式通过 UCI 协议驱动，不联网。

## 构建前置

从 Pikafish 2026-09-06 发布包中取以下文件放入 `vendor/`（不入库）：

| 平台 | 引擎文件 | 组件内文件名 |
| --- | --- | --- |
| Windows x86_64 | `Pikafish-Windows-x86-64-universal.exe` | `engine/pikafish.exe` |
| macOS（universal） | `Pikafish-MacOS-universal` | `engine/pikafish` |

另需 `pikafish.nnue`、`Copying.txt`、`NNUE-License.md`。
组件运行时取自构建用 Python 的 `base_prefix`：Windows 是精简的 `python.exe` + DLL；
macOS 是可重定位的 python-build-standalone（`runtime/bin/python3` + dylibs）。

## 构建

```powershell
# Windows
engine/.venv/Scripts/python.exe extensions/pikafish/build_component.py --engine-dir extensions/pikafish/vendor
engine/.venv/Scripts/python.exe extensions/pikafish/build_extension.py
```

```bash
# macOS Apple Silicon
engine/.venv/bin/python extensions/pikafish/build_component.py \
  --engine-dir extensions/pikafish/vendor --platform darwin --arch arm64
engine/.venv/bin/python extensions/pikafish/build_extension.py \
  --component extensions/pikafish/dist/pikafish-uci-1.0.0-darwin-arm64.zip \
  --out extensions/pikafish/dist/pikafish-extension-1.0.0-macos-arm64.zip
```

产物：

- `dist/pikafish-uci-1.0.0-<platform>-<arch>.zip`：组件（精简 CPython runtime + `worker.py`
  + `pikafish_uci/` + 平台引擎 + `pikafish.nnue` + 许可证）。
- `dist/pikafish-extension-1.0.0[-macos-arm64].zip`：扩展（`extension.json` + 内嵌 `component.zip`）。

`build_component.py` 不会删除已存在的 staging 目录（`dist/pikafish-uci-1.0.0`），
重复构建前请先人工确认并移除。

## 组件协议（NDJSON，一行一个 JSON）

请求：`{"id": <str|int>, "model": "pikafish-uci", "input": {...}}`，行不超过 65536 字节。

| input 字段 | 类型 | 默认 | 范围 |
| --- | --- | --- | --- |
| `fen` | string | 必填 | 10 行 × 9 列的中国象棋 FEN |
| `depth` | int | 16 | 4–40 |
| `multipv` | int | 3 | 1–8 |
| `threads` | int | 2 | 1–8 |
| `hash_mb` | int | 64 | 16–512 |
| `movetime_ms` | int | 0 | 0–30000（0 表示按 depth 搜索） |

成功响应：`{"id": ..., "result": {...}}`，`result` 字段：

| 字段 | 说明 |
| --- | --- |
| `fen` | 规范化的输入 FEN |
| `bestMove` | 引擎首选着法，如 `h2e2` |
| `ponder` | 可选，引擎给出的应对着法 |
| `depth` / `seldepth` | 首选着法的搜索深度 |
| `nodes` / `nps` / `timeMs` | 引擎统计 |
| `score` | `{"type": "cp"|"mate", "value": int}`，行棋方视角 |
| `lines` | 每路 `{multipv, depth, seldepth, score, pv}` |
| `engine` | `{"name": 引擎名}` |

可预期的输入错误返回 `{"id": ..., "error": "<message>"}`；未知异常只写 stderr
并返回 `{"id": ..., "error": "model inference failed"}`。stdout 只输出协议行。

## 测试

```powershell
engine/.venv/Scripts/python.exe -m pytest extensions/pikafish/tests -q
```

`tests/test_package_smoke.py` 在 `dist/` 两个 ZIP 都存在时把组件 ZIP 解到临时目录，
用包内 `runtime/python.exe -B -u worker.py` 真实运行引擎；也可直接执行该文件得到 JSON 报告。

## 设备映射（面板侧，不在组件里）

面板只有一块棋盘（虚拟棋盘：木纹底、棋线、实心棋子、推荐着法箭头），设备画面里识别出的局面直接画在上面，分析与推荐照常运行：

1. **识别**：由引擎里的棋盘模型（`models/chessboard.onnx`）完成，棋盘位置和 9×10 个交叉点网格都由模型给出，不需要标定、不需要采集模板。
   打开「自动识别」后每 1.5 秒识别一次（静默，同一局面连续两次才采纳）；「分析一次」＝识别一次再分析当前局面，不管轮到谁。
2. **校准**：没识别到棋盘或棋盘比例异常时，点「校准棋盘」叠上设备画面，在画面上拖——拖中间整体移动，
   拖四个角缩放（按住 Shift 自由拉伸），空白处拖出矩形重新拉网格；「恢复自动」回到模型给的网格，「完成」回到虚拟棋盘。手动网格不存档。
3. **自动走棋**：轮到我方、棋盘与最近一次识别一致、分析已出结果时，按最佳着法在设备上依次点起点和终点
   （宿主 `device.tap`，需要 `device.input` 权限，归一化坐标，最短间隔 150 ms）；点完重新识别确认走成，
   没走成会补点终点、再完整点一遍，三轮都不行才停止。推荐着法不合法、点击失败、设备断开也会立刻停止。
   必须手动开启，不会持久化。

**我方与轮到谁**：画面下方的一方就是我方。第一次认出开局时红先；其它局面默认轮到我方；之后由前后两次识别的差异推断（谁刚落了子，就轮到另一方）。
只在轮到我方时分析并画出推荐着法，对方走棋时不分析。推断错了在「轮到谁」里切换。

识别用宿主的 `vision.chess`（`vision.read` 权限）；除自动走棋外不向设备发送任何输入。

## 许可证

Pikafish 以 GPLv3 发布：组件随包附 `Copying.txt` 与 `NNUE-License.md`。
本目录打包的是 Pikafish 上游二进制，不是 Pikafish 官方发布的构建。
