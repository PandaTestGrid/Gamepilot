# 工具扩展（本地包第一版）

> 第三方 Web 插件、manifest v2、仓库安装和 SDK 见 [plugin-system.md](plugin-system.md)。

扩展可提供完全自定义的HTML界面、面板默认位置和打开命令；宿主负责安装、启停、布局、权限与本地模型进程。
不是HTTP服务，不把模型或Python运行环境并入主安装包。

## 使用

点击顶部设置齿轮右侧的扩展图标，打开可停靠到左侧或右侧的扩展管理面板。不再另占一整行扩展菜单。设置 → 扩展现在只提供跳转入口，不重复维护一份管理列表。
管理面板沿用原header样式并可拖动，搜索框下面列出真实已安装扩展；安装ZIP先确认可信来源；也可以把 ZIP 直接拖进扩展管理面板（拖入后同样走确认安装）。齿轮提供启用、禁用和卸载（需确认）。点击“打开”才打开具体扩展工具，管理侧栏与工具面板互不替代。
当前没有在线商城或推荐列表。隐藏管理面板保留安装进度和搜索状态。
扩展声明left/right/center/bottom/window默认位置；用户拖动面板header调整停靠位置，宿主记忆布局，不再显示重复的位置下拉框。工具面板的独立窗口图标仍提供窗口入口。
独立窗口通过已有Tauri窗口桥创建，浏览器预览不能保证原生窗口能力。

DouZero示例包位于外部测试目录 `dist/douzero-extension-1.0.0.zip`；包含自定义牌桌HTML和可重定位模型组件。
界面包含角色、手牌、底牌、完整公开历史、示例/重置/分析、推荐出牌和候选原始评分。
这不是自动斗地主：截图识别、跨帧状态维护和真实设备自动选牌仍需后续适配。

斗地主辅助的包源码在 `extensions/douzero/`（`build_extension.py` 复用已安装的模型组件，只换清单），产物为 `douzero-extension-<版本>.zip`。面板 `view` 为 `douzero.assistant.v1`，权限 `model.infer` + `storage` + `vision.read`，要自动出牌还需要 `device.input`（1.5.0 起）。默认界面是透明全息牌桌（手牌、底牌、各家出牌与剩余张数、记牌器、推荐出牌高亮），「校准」时才叠上设备画面，用来框选各出牌区域和点选「出牌」「不出」按钮的位置。

中国象棋辅助的包源码在 `extensions/pikafish/`，产物为 `pikafish-extension-<版本>.zip`。它复用同一套宿主固定视图机制：
面板 `view` 为 `pikafish.assistant.v1`，权限 `model.infer` + `storage`，模型组件 `pikafish-uci`（Python 包壳 + 官方 Pikafish UCI 引擎 + NNUE）。
界面是象棋棋盘、摆棋/撤销/重开/翻转、FEN 应用、推荐着法、评分与候选变化；只分析局面，不识别屏幕、不自动操作设备。详见[中国象棋辅助](./pikafish-assistant.md)。

## 包结构

```text
extension.json
component.zip       # 可选，本地模型组件包
```

扩展包按平台构建：内嵌组件的 manifest 平台必须与宿主一致（`win32/x86_64` 或 `darwin/arm64`）。
同一个扩展在 Windows 与 macOS 上使用各自的 ZIP；安装到不匹配的平台会在安装阶段被拒绝，
不会留下半装状态。

清单示例（宿主固定视图；不再有 `ui/index.html` 之类的网页入口）：

```json
{
  "schemaVersion": 1,
  "id": "pikafish",
  "name": "中国象棋辅助",
  "version": "1.0.0",
  "permissions": ["model.infer", "storage"],
  "panels": [{"id":"board","title":"中国象棋","view":"pikafish.assistant.v1","location":"right"}],
  "commands": [{"id":"open-board","title":"打开中国象棋辅助","panel":"board"}],
  "component": "component.zip",
  "modelComponent": "pikafish-uci",
  "checksums": {"component.zip":"<SHA256>"}
}
```

`panel.view` 只能是宿主已注册的固定视图（当前为 `douzero.assistant.v1`、`pikafish.assistant.v1`、`gomoku.assistant.v1`、`go.assistant.v1`、`perfdeck.perf.v1`），
带 `entry` 的旧网页面板在安装时就被拒绝；宿主不执行安装包里的 HTML/JS。

checksums必须覆盖除extension.json外的全部普通文件。禁止路径穿越、链接、重复路径和未校验文件。
有component字段时，modelComponent必须与嵌套组件id一致。已安装的同id模型视为共享组件，不自动覆盖。
卸载扩展不自动删除可能被工作流或其他扩展使用的模型运行组件。

## 自定义界面与SDK

第一版每个面板是自包含HTML：CSS、脚本内联，图片可使用data URL；没有构建框架限制。
自定义布局不代表使用另一套产品主题。扩展应消费宿主注入的 `--gp-bg-canvas`、`--gp-bg-panel`、`--gp-bg-raised`、`--gp-line`、`--gp-fg`、`--gp-dim`、`--gp-faint`、`--gp-brand`、`--gp-failed`、`--gp-font-family`、`--gp-font-size`、`--gp-control-height`。
这些值随宿主主题同步，不需要读取父窗口DOM，也不会因换主题重载工具状态。
窄侧栏采用单列紧凑布局、24px控件、约11px字号；不要硬编码另一套绿底/金色主题或大字号展示卡。
脚本可直接使用宿主注入的SDK：

```javascript
const result = await gamepilot.invoke('model.infer', {
  input: {position:'landlord',hand:[],three_landlord_cards:[],history:[]},
  timeout_ms:10000
});
const {value} = await gamepilot.invoke('storage.get', {});
await gamepilot.invoke('storage.set', {value:{position:'landlord'}});
```

以上推理输入仅示意字段，实际需要合法牌局。
`gamepilot.context`包含extension元数据、panel声明和permissions。
存储是扩展私有的最大1MiB JSON对象。model.infer只可访问扩展清单绑定的组件。
后端再次校验启用状态和权限，不能靠前端伪造授权。禁用/卸载会取消在途推理。

界面运行在仅allow-scripts的sandbox iframe，没有same-origin权限；CSP禁用网络、表单、外部脚本和嵌套框架。
宿主使用会话化通信桥处理SDK请求，不向扩展暴露原始引擎RPC、Tauri对象、文件路径访问或设备输入。
此隔离不等于本地代码沙箱：附带模型组件含可执行代码，必须只安装可信来源。
checksums不是发布者签名。第一版没有在线市场、签名发布、任意设备API或动态工作流节点SDK。
已有通用本地模型节点继续复用同一模型运行层，不再提供重复的本地模型设置安装页。

## 性能采集（`perf.*`）

**PerfDeck**（扩展 id 仍是 `happyperf`）把 Android/iOS/PC 性能采集放进本地组件运行，
面板用宿主固定视图 `perfdeck.perf.v1`：

- 权限：`perf.read`（设备/应用/指标/样本/历史）、`perf.control`（开始/停止/取消/导出）；
- 方法：`perf.capabilities`、`perf.devices`、`perf.apps`、`perf.metrics`、`perf.start`、
  `perf.job`、`perf.cancel`、`perf.poll`、`perf.stop`、`perf.sessions`、`perf.export`；
- `perf.start` / `perf.stop` 立即返回 `jobId`，面板轮询 `perf.job`，避免组件单次请求超时被杀；
- 采集数据落在 `config_dir()/perf/<扩展id>`，不写工作区；组件禁用/卸载时停止；
- 支持 Android、iOS（macOS/Windows 宿主）和 Windows PC 进程（仅 Windows 宿主）；边界见[方案](./happyperf-plugin.md)。

## 视觉 SDK（`vision.*`）

权限都是 `vision.read`；调用走 `extension.call`，宿主侧方法白名单只有一份：`engine/src/gamepilot/core/extensions/vision_methods.py`（`VISION_METHODS` 全部方法、`VISION_EXPENSIVE` 昂贵方法）。昂贵方法每个扩展同一时刻只允许一个（再调用报「Extension vision is busy」），禁用/卸载扩展会取消在途调用；`deviceId` 必须是引擎里已有的设备会话（前端宿主另外把它绑定到当前设备）。

| 方法 | 说明 |
|---|---|
| `vision.models` | `{models:[{id,name,classes,role}], classifiers:[{id,name,classes,inputSize,color}]}`。`models` 只列已登记的固定类别 YOLO 模型，`role` 为 `locator`（定位器，类别 `["目标"]`）或 `detector`（缺省）；`classifiers` 来自 `config_dir()/classifiers/` 的分类器登记表。旧字段不变 |
| `vision.devices` / `vision.capture` / `vision.detect` / `vision.matchTemplates` / `vision.chess` / `vision.gomoku` / `vision.go` | 既有方法，行为不变 |
| `vision.detectClassify` | 定位器找框 → 从整帧裁图 → 分类器批量分类 → 阈值过滤 |
| `vision.classify` | 对调用方给的整帧像素框分类（不跑定位器） |

### `vision.detectClassify`

请求（严格键集合，多余键报错）：

```jsonc
{
  "deviceId": "…",
  "locatorModel": "loc-2026….pt",     // vision.models().models[].id，任意固定类别模型都可（类别被忽略）
  "classifierModel": "cls-2026…",     // vision.models().classifiers[].id
  "regions": [{"id":"hand","x":0.1,"y":0.7,"width":0.8,"height":0.28}],  // 可选；1–5 个，id ∈ hand/self/up/down/bottom，归一化；不传 = 整帧一个区域（id "hand"）。数组顺序 = 区域优先级
  "locatorConfidence": 0.25,          // 0..1
  "iou": 0.5,                         // 0.1..0.9，定位器 NMS，也是跨区域去重阈值
  "imgsz": 640,                       // 480/640/800/960/1280
  "minConfidence": 0.5,               // 分类器 top1 概率下限 0..1
  "minMargin": 0.1,                   // top1−top2 概率差下限 0..1；0 = 关闭
  "pad": 0.05,                        // 可选，覆盖分类器元数据的外扩比例 0..0.3
  "cropTop": 0.5,                     // 可选，只取框上部这一比例（0.1..1）；缺省用分类器元数据的 cropTop，再缺省不裁
  "frameId": "…"                      // 可选：固定「界面当前显示的截图」（同 matchTemplates），否则抓设备当前帧
}
```

响应：

```jsonc
{
  "frameId": "…", "width": 1920, "height": 864, "imageBase64": "…",
  "detections": [
    {"label": "A", "confidence": 0.97, "regionId": "hand",
     "box": {"x": 412, "y": 640.5, "width": 77, "height": 254},   // 整帧像素
     "source": "locator+classifier", "locatorConfidence": 0.91, "margin": 0.93, "classIndex": 9}
  ],
  "ambiguous": 0,   // 被 minMargin 丢弃的框数（语义对齐 matchTemplates.ambiguous）
  "turnClock": { "seat": "self|left|right", "box": {…}, "score": 0.3 },  // 斗地主倒计时闹钟的位置；没有闹钟或分不清是 null
  "rejected": 2,    // 被 minConfidence 丢弃的框数（先判置信度，再判 margin，一个框只计一次）
  "located": 14,    // 去重后送去分类的框数；located = len(detections) + ambiguous + rejected
  "timings": {"locateMs": 31.2, "classifyMs": 1.6, "totalMs": 44.0}
}
```

约定：`label` 是分类器类别字符串；`confidence` 是**分类器 top1 概率**（不乘定位器置信度）；`box` 夹在画面内且宽高 > 0；`detections` ≤ 2048，区域按请求顺序、同一区域内按 `x` 升序（手牌从左到右）。去重：区域内做类别无关 NMS；跨区域靠前区域优先，后面区域里与已保留框 IoU ≥ `iou` 或 80% 以上被包含的框丢弃。裁图从**整帧**取（可越过区域边界）。成功后本帧成为界面展示帧，可被后续调用用 `frameId` 固定；旧 `frameId` 之后报「截图已失效，请刷新截图」。

### `vision.classify`

```jsonc
{ "deviceId": "…", "classifierModel": "cls-…",
  "boxes": [{"regionId": "hand", "x": 412, "y": 640, "width": 77, "height": 254}],   // 整帧像素，1–256 个；regionId 可选（默认 "hand"）
  "minConfidence": 0.5, "minMargin": 0.1, "pad": 0.05, "cropTop": 0.5, "frameId": "…" }
```

响应同上，但没有 `located`、`timings` 里没有 `locateMs`，`source` 为 `"classifier"`；每个检测多一个 `index`（对应请求 `boxes` 的下标），输出顺序 = 请求顺序（不按 `x` 排序），超出画面的框直接报错（中文，指明第几个框）。

错误一律中文并说明怎么办：模型不存在 / 不是固定类别模型（不能当定位器）/ 分类器未登记或文件缺失 / 登记与 ONNX 不一致 / 截图已失效 / 视觉服务正忙。模型名只接受 `vision.models` 列出的 id，路径、`..`、盘符、URL 一律拒绝。分类器运行时 `core/classifier/classifier_runtime.py`：onnxruntime 优先（单线程），没有则 `cv2.dnn`（逐张推理，批大小变化会让 opencv 5.0 的 dnn 崩溃）；预处理严格按分类器元数据（`inputSize` = [宽, 高]、`color`、`input.channelOrder`、`input.range`、`pad`，归一化已在模型内）；会话按 (路径, 大小, mtime) 缓存，最多 2 个，文件变了自动重载。
## 自检

在engine目录（会真实写入配置目录，可用 `GAMEPILOT_CONFIG_DIR` 指到临时目录）：

```powershell
uv run python tools/check_extension.py --install S:/game/douzero-test/dist/douzero-extension-1.0.0.zip --request S:/game/douzero-test/examples/douzero-opening.json
uv run python tools/check_extension.py --install S:/game/Gamepilot-latest/extensions/pikafish/dist/pikafish-extension-1.0.0.zip --id pikafish --panel board --expect-key bestMove --request ../extensions/pikafish/examples/analysis.json
```

脚本检查安装、面板读取、真实本地模型推理和禁用访问拒绝，不点击真实设备，退出回收进程。
