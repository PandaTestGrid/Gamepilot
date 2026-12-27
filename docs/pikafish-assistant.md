# 中国象棋辅助（Pikafish）

> 旧扩展平台的实现记录；新扩展契约见 [plugin-system.md](plugin-system.md)。

宿主内置视图 `pikafish.assistant.v1` + 本地模型组件 `pikafish-uci`。组件是「Python 包壳 + 官方 Pikafish UCI 引擎 + NNUE」，
由用户安装扩展 ZIP 时一并装入；主程序不内置引擎、NNUE 或象棋模型。

## 能力边界

- 只分析棋盘局面：返回推荐着法、评分、候选变化与搜索统计，**不发送点击/按键，也不自动操作设备**。
- 不读取屏幕、不做棋子识别。局面由用户点击摆棋、点击走子或粘贴 FEN 建立。
- 固定深度搜索，不做时间控制、开局库、云库、后台思考或自动走子。

## 使用

1. 扩展管理里安装 `pikafish-extension-<版本>.zip`（内含组件 `component.zip`），启用后点「打开」。
2. 棋盘默认是标准开局，**红方在下、红先行**。点自己的棋子选中，绿点标出可走点，点目标格落子。
3. 「摆棋」进入摆棋模式：先在棋子栏选红/黑棋子再点棋盘落子，选「清除」后点棋盘擦掉该格。再次点「摆棋」返回对局模式。
4. 「分析」把当前局面交给 Pikafish；「停止」放弃在途结果。走子后会自动重新分析一次。
5. 右侧显示推荐着法（中文记谱 + UCI 坐标）、评分、深度/节点/耗时与候选变化；点候选朝它走，或点「走这步」走推荐着法。
6. 「撤销」回退一手；「重开」回到标准开局；「翻转」换上下方向，不改变局面。FEN 输入框可粘贴局面后「应用」。

缺帅或将时「分析」不可用：Pikafish 会拒绝缺王的局面。

## 棋盘与坐标约定

- 9 列（file a–i）× 10 行（rank 0–9），与 UCI 象棋坐标一致：`a0` 是黑方底线最左，`i9` 是红方底线最右。
- FEN 与 UCI 相同：大写为红（K 帅、A 仕、B 相、N 马、R 车、C 炮、P 兵），小写为黑（k 将、a 士、b 象、n 马、r 车、c 炮、p 卒）。
  行棋方 `w` 为红、`b` 为黑。标准开局：
  `rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1`
- 走法在面板内部以 0–89 的格号表示，导出为 UCI 时再换算回 `a0`–`i9`。
- 中文记谱：红方纵线从右往左数一至九，黑方从左往右数 1–9；同一纵线有两枚同种子时用「前/后」区分。

## 组件接口

扩展通过宿主 SDK 调用 `model.infer`，输入是纯 JSON：

```json
{"fen":"rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
 "depth":16,"multipv":3}
```

| 字段 | 范围/默认 | 说明 |
| --- | --- | --- |
| `fen` | 必填 | 完整 FEN；10 行、每行 9 格、恰好一枚帅和一枚将 |
| `depth` | 4–40，默认 16 | 固定深度 |
| `multipv` | 1–8，默认 3 | 候选变化路数 |
| `threads` | 1–8，默认 2 | 引擎线程数 |
| `hash_mb` | 16–512，默认 64 | 引擎置换表大小 |
| `movetime_ms` | 0–30000，默认 0 | 非 0 时改为按时间搜索 |

响应同时包含最佳着法与每一路候选：

```json
{"fen":"…","bestMove":"h2e2","ponder":"h9g7","depth":16,"seldepth":24,
 "nodes":412345,"nps":2100000,"timeMs":196,
 "score":{"type":"cp","value":29},
 "lines":[{"multipv":1,"depth":16,"seldepth":24,"score":{"type":"cp","value":29},"pv":["h2e2","h9g7"]}],
 "engine":{"name":"Pikafish 2026-09-06"}}
```

`score` 是**行棋方视角**（引擎原样输出）：`type` 为 `cp`（百分兵）或 `mate`（步数）。面板统一换算成红方视角显示；
cp 不是胜率，不同引擎版本/NNUE 不保证分数可比。

## 打包与安装

源码、构建脚本与协议测试在 `extensions/pikafish/`，构建产物在 `extensions/pikafish/dist/`：

```powershell
engine/.venv/Scripts/python.exe extensions/pikafish/build_component.py --engine-dir extensions/pikafish/vendor
engine/.venv/Scripts/python.exe extensions/pikafish/build_extension.py
```

扩展包清单声明 `permissions: ["model.infer","storage"]`、面板 `view: "pikafish.assistant.v1"`、
`modelComponent: "pikafish-uci"`。与斗地主一致：内置视图由宿主 React 代码渲染，不执行安装包里的 HTML/JS；
卸载扩展不会自动删除引擎组件。

## 验收与自检

- 引擎：`cd engine && uv run pytest tests/extensions -q`（视图白名单）；组件协议与 FEN 校验在 `extensions/pikafish/tests`。
- 端到端（会真实写入配置目录，请指定临时目录）：

  ```powershell
  $env:GAMEPILOT_CONFIG_DIR = "S:/game/pikafish-test/config"
  cd engine
  uv run python tools/check_extension.py --install S:/game/Gamepilot-latest/extensions/pikafish/dist/pikafish-extension-1.0.0.zip --id pikafish --panel board --expect-key bestMove --request ../extensions/pikafish/examples/analysis.json
  ```

  该脚本安装扩展、读取面板描述、跑一次真实推理、验证禁用后拒绝访问，并在退出时回收引擎进程。

## 许可

Pikafish 为 GPL-3（见组件内 `Copying.txt`），NNUE 另附 `NNUE-License.md`。这里分发的是用户自备的官方发布二进制；
本项目不声称是 Pikafish 官方构建或官方发行渠道。厂商/皮肤、引擎版本变化都可能影响着法与评分，人工核对仍然必要。
