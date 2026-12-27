# RPC 契约（前端 ⇄ 引擎）

> 契约实现：`engine/src/gamepilot/rpc/`（服务端）· `apps/desktop/src-tauri/src/engine.rs`（桥）· `apps/desktop/src/lib/rpc.ts`（客户端）
> 契约常量：`engine/src/gamepilot/protocol.py`
>
> **改这里之前先读** [`CONVENTIONS.md` §5](./CONVENTIONS.md#5-契约与版本)。

## 工具扩展

- 扩展是独立进程（Python/可执行文件），通过 NDJSON JSON-RPC 与宿主通信；清单/运行时/UI 契约见 [plugin-system.md](./plugin-system.md)。
- `extension.list` `{}` → `{extensions:[{id,name,version,enabled,installed,path,commands,views,runtime:{type,status,error?}}],root}`。
- `extension.install` `{source:本地ZIP}` → `{accepted:true}`，通过 `extension.progress` 通知安装阶段；state 为 installing/ready/error，progress 为0–100。
- `extension.create` `{id,name,description?,version?,commands?:[{id,title,code}],view?:{title,render,action?}}` → `{id,name,version,installed,enabled,commands,views}`：安装并启用 Python SDK 扩展；至少提供命令或视图。面板声明为 `main`，从「扩展 → 已安装」打开。各代码字段为 Python 函数体：命令接收 `ctx,args`，渲染接收 `ctx,state` 并返回 `{ui,state?}`，动作接收 `ctx,action,values,state` 并返回新状态；面板可用 `run_command(ctx, id, args)` 复用命令。
- `extension.remove` `{id}` → `{removed:true}`；同时停止扩展进程并删除安装目录。
- `extension.rollback` `{id}` → `{id,version,previousVersion,installed,enabled}`；回滚到上一版本并停止旧进程。
- `extension.enable` `{id,enabled:boolean}` → `{enabled}`；禁用会停止扩展进程并拒绝后续命令/视图调用。
- `extension.command` `{id,command,args?}` → `{result}`；执行清单声明的命令，惰性启动扩展进程。
- `extension.view` `{id,view,state?}` → `{extension,view,ui,state}`；返回宿主渲染的声明式 JSON UI 树。
- `extension.action` `{id,view,action,values?,state?}` → `{extension,view,ui,state}`；把视图动作交给扩展处理后重新渲染视图。
- `extension.invoke` `{id,method,params?}` → `{result}`；调用扩展 SDK 注册的自定义 RPC。
- `extension.registry` / `extension.registry.install`：读取官方仓库并按平台下载安装。
- 扩展进程拥有当前用户权限，可自由访问文件/进程/网络/设备；安装前必须明确确认可信来源。宿主 API（`engine.call`、`vision.capture`、`devices.list`、`storage.*`、`events.*`）定义见 plugin-system.md。

## 本地模型组件

- `modelComponent.list` `{}` → `{components:[{id,name,version,installed,running,sizeBytes,path}],root}`。
- `modelComponent.install` `{source:本地ZIP绝对路径}` → `{accepted:true}`；后台校验解包到用户数据目录。组件含可执行代码，仅安装可信来源；checksums 仅校验完整性，不是签名认证。
- `modelComponent.remove` `{id}` → `{removed:true}`；停止组件进程并卸载。
- `modelComponent.stop` `{id}` → `{stopped:true}`；仅释放进程，保留安装文件，下次推理按需启动。
- `modelComponent.progress` 通知：`{state,stage,progress,error?}`，progress 为0–100，state 为 installing/ready/error。
- 工作流 `inference` 参数：`{component,input:JSON文本,output,timeout_ms}`。引擎通过受管子进程 stdin/stdout NDJSON 推理，不使用 HTTP 或端口；`input` 递归解析变量引用，完整响应写入文本变量。旧 URL 节点明确拒绝执行。

## Android 虚拟屏与应用

- `device.apps` `{deviceId}` → `{apps:[{name,packageName}]}`：已连接 Android 的可启动应用，使用当前 scrcpy 5.0.1 server 的 `list_apps=true` 返回设备本地化应用名（含中文）及包名，不开启投屏会话。
- `device.showTouches.get` `{deviceId}` → `{enabled:boolean}`：用 `settings --user current get system show_touches` 读取已连接 Android 当前用户的设置；`1` 为开启，`0` 或缺省键返回的字面 `null` 为关闭；空输出和其他无效值仍报错，读取不写入默认值。
- `device.showTouches.set` `{deviceId,enabled:boolean}` → `{ok:true,enabled:boolean}`：用 `settings --user current put system show_touches 0|1` 显式写入并读回校验；必须是真布尔值，不接受多余字段。此设置按 Android 用户持久保存，同用户主屏/虚拟屏会话共享，不重启会话、断开时不自动还原；命令失败、无效设置值或读回不一致均报错。仅控制系统开发者触点设置，不保证普通 scrcpy 注入触摸显示指示点；见下方完整约束中的 AOSP 源码说明。
- `device.virtualDisplay.create {deviceId,width,height,dpi,packageName}` → `{deviceId,uri}`：独立 UUID 虚拟屏会话；复用标准连接通知，主屏不关闭。关闭返回的会话时仅释放其所属 server/display。
- `device.apk.install {deviceId,path}` → `{ok:true}`：Android APK 安装。
- `device.app.start` `{deviceId,packageName}` → `{ok:true}`：仅接受这两个字段；`deviceId` 必须是无首尾空白的非空设备 identity，`packageName` 复用 Android 包名校验（最多 255 UTF-8 字节，不接受 scrcpy 特殊启动前缀）。必须是已就绪、未关闭的 Android 会话及存活的 scrcpy 控制通道。向当前连接发送 scrcpy 5.0.1 `START_APP` 报文：`type=16`（u8）+ UTF-8 字节长度（u8）+ 包名字节，由官方 server Controller 定位当前屏幕（含虚拟屏）。不使用 adb `am start`、不重连、不创建会话；缺失会话、非 Android、通道未就绪或发送失败均报错。`ok:true` 仅表示报文已发送，不保证 Android 应用启动成功（此控制消息没有启动结果应答）。
- [完整约束、生命周期和 scrcpy 5.0.1 协议差异](./android-virtual-display.md)。

## 手动映射输入与映射方案

- 流程忙时拒绝手动映射事件，不暂停流程；启动流程、断开设备会结束所有手动映射会话并释放触点。设备必须支持多指输入。单设备至多保留 256 个会话 ID（含已结束 ID），超限明确报错，重连重置，避免无限增长。

## AI 参考样本与训练标注（独立持久化）

- **样本**仅给 YOLOE 及工作流识别提供参考，不参与训练：图片放在识别器 `examples`，文字放在 `textPrompts: [{label,text}]`；`label` 是输出类别，`text` 是目标描述。`recognizer.create` / `recognizer.update` / `recognizer.detail` / `recognizer.preview` 均支持文字参考，固定类别模型（`fixed`）的 `classes` 与文字提示不是同一概念。
- **标注**是手动画框或采纳智能候选后产生的训练数据，独立写入工作流 `annotations.json` 与 `annotations/`。训练体检和导出只读取这份标注，不读取识别器的图片、文字参考。仅有标注也可保存，不要求先创建识别器。
- `recognizer.annotations.save`：参数 `{deviceId?, workflowRoot?, label, annotations: [{rect:[x,y,w,h], label, image, width?,height?}], oldLabel?}`。`image` 必须是可解码的整帧图片 data URL；按归属 `label` 整组替换，空数组清空该组，不修改其他组。`oldLabel` 可迁移纯标注组归属。返回 `{label, annotations, count}`。
- `recognizer.annotations.load`：参数 `{deviceId?, workflowRoot?, label}`，返回 `{label, annotations:[{rect,label,image,width,height,...}], count}`。没有该组返回空数组，损坏数据明确报错，不静默当空数据。
- 本地录像项目版本 2 将草稿分为 `samples`、`annotations`、`textPrompts`，兼容读取版本 1。打开草稿不触发训练；自动恢复只补录像和训练标注，参考以当前识别器为准。
- 左侧默认控制设备，控制工具排第一；选择矩形后连续创建数据标注。右侧「框选样本」启动持续样本模式，复用大画面，显式结束或切换工具才退出。样本框（虚线/样本标签）与数据标注框（实线/标注标签）在同帧同时显示。“样本 / 标注”页签仅切换右栏列表。智能候选采纳后进入标注；显式转换移出原用途。清空标注不会删除参考样本。
- 老数据不自动从参考样本转为训练标注，避免意外参与训练；需要在界面明确转换并重新保存。清空已有识别器全部参考会禁用该识别器以保留工作流引用；后续补充参考后需在素材区重新启用。
- 文字提示需要包含新文字编码逻辑的 YOLOE worker 组件，已安装旧组件时需要重新构建并安装组件。

## 1. 传输与分帧

| 项 | 值 |
|---|---|
| 传输 | 子进程 stdin/stdout（Tauri sidecar） |
| 分帧 | **NDJSON**：一行一个 JSON 对象，UTF-8，行尾 `\n` |
| 协议 | JSON-RPC 2.0 子集 |
| 当前版本 | `PROTOCOL_VERSION = 3` |

**铁律**：引擎 stdout 只能出现协议帧；所有日志走 stderr。

引擎入口显式把 stdin / stdout / stderr 设为 UTF-8，不依赖 Windows 系统代码页（GBK 等）或终端设置。
Rust 读取 stdout 时记录并跳过编码错误的整行，继续接收后续响应；stderr 按字节分行并容错解码，避免一条第三方日志截断后续诊断。

Rust 桥的调度规则：

- 帧里带 `id` → 视为响应，按 `id` 路由给等待的调用方（普通请求 10s、设备扫描 30s、连接等首帧 45s）
- 帧里不带 `id` → 视为通知，转成 Tauri 事件 `engine://event` 发给前端

## 2. 信封

请求（前端 → 引擎）：

```json
{ "jsonrpc": "2.0", "id": 1, "method": "engine.ping", "params": {} }
```

成功响应：

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "pong": true } }
```

失败响应：

```json
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32601, "message": "未知方法: foo", "data": { "known": ["engine.ping"] } } }
```

**错误文案到界面**：

- 引擎的 `error.message` 是 `f"{异常类名}: {原因}"`（例如 `RuntimeError: 『相机』还在被使用，先改掉再删：…`），
  `data` 是给排查用的附加信息，**都不该原样糊到界面上**；
- Rust 桥只取 `error.message` 拼成 `引擎返回错误: …`（`src-tauri/src/engine.rs`）；
- 前端 `lib/rpc.ts: rpc()` 是**唯一出口**：把 reject 值统一成 message 清理过的 `Error`
  （拆信封 → 去掉 Python 异常类名前缀 → 去掉 `KeyError` 的引号，原始值挂在 `cause` 上）。
  所以调用方只管 `error.message`，不用各自拆信封；文案规则的单测在 `lib/rpc.test.ts`。

通知（引擎 → 前端，无 `id`）：

```json
{ "jsonrpc": "2.0", "method": "engine.ready", "params": { "version": "0.0.1", "protocol": 1 } }
```

约定：`params` 必须是对象（没有参数就传 `{}`），数组或裸值一律拒绝（`-32600`）。

## 3. 方法表（前端 → 引擎）

### `engine.ping`

连通性自检。前端「骨架自检」按钮走的就是它。

- params：`{}`
- result：`{ "pong": true, "version": "0.0.1", "protocol": 1, "ts": 1730000000.123 }`

### `engine.info`

运行时信息，用于「关于」面板与问题排查。

- params：`{}`
- result：

```json
{
  "name": "gamepilot-engine",
  "version": "0.0.1",
  "protocol": 1,
  "python": "3.14.0",
  "platform": "macOS-15.0-arm64",
  "pid": 12345,
  "methods": ["engine.info", "engine.ping", "engine.shutdown"]
}
```

### `engine.diagnostics`

**这台机器的运行环境快照**：引擎自己（版本 / Python / 打包态 / 解压目录 / 可执行文件大小与时间）+ `adb` 的真实处境
（路径 / 版本 / 5037 端口被谁听着 / `adb devices -l` 的原始输出与 stderr）+ 各资源路径。

为什么有它：打包版自带依赖，所以"在别人电脑上跑不起来"几乎不是 Python 问题，而是 adb 那一层
（自带的 `adb.exe` 被杀软拦、5037 上蹲着模拟器/Android Studio 的另一个 adb、手机没授权、没装 USB 驱动）。
界面上出错时红条右边有 **「复制诊断」**（走的就是这个方法），点一下就能把这段发给开发者。

- params：`{}`
- result：

```json
{
  "engine": { "version": "0.0.1", "python": "3.13.5", "frozen": true,
              "bundleRoot": "C:\\Users\\me\\AppData\\Local\\Temp\\_MEI0000e5a02",
              "exePath": "…\\GamePilot\\gamepilot-engine.exe", "exeSize": 201678509, "exeMtime": "2026-10-19T20:31:08" },
  "adb": { "adbPath": "…\\_MEI0000e5a02\\adb\\adb.exe", "adbExists": true,
           "adbVersion": "Android Debug Bridge version 1.0.41", "adbVersionError": null,
           "devices": ["List of devices attached", "…\\tdevice product:vermeer model:23113RKC6C"],
           "devicesError": null, "devicesExit": 0,
           "port5037Owner": "adb.exe (PID 11308)", "adbFromEnv": "…\\adb\\adb.exe" },
  "paths": { "adbDir": "…", "scrcpyServer": "…", "ocrModelDir": "…", "tempDir": "…", "cwd": "…" }
}
```

`exeSize` / `exeMtime` 那一对是给"装了新版却还跑着旧引擎"准备的：安装时旧引擎进程还占着
`gamepilot-engine.exe`，静默安装会跳过它（重装了还是老毛病）—— 拿这两个值跟刚装的那份对一下就知道。

日志里也有对应的一行（首次扫设备时自动写，不用点任何东西）：

```text
INFO gamepilot.rpc: 引擎启动: …\\gamepilot-engine.exe（201678509, 2026-10-19T20:31:08）
INFO gamepilot.devices.env: adb 环境: adb=…\\_MEI0000e5a02\\adb\\adb.exe · version=Android Debug Bridge version 1.0.41 · 5037=adb.exe (PID 11308) · 设备=1 台
```

### `device.list`

扫描可用设备（adb 真机/模拟器 + iOS + macOS / Windows 本机窗口；**不再包含 Mock**）。**第 1 块已实现**。
本机 MuMu / 雷电 / 夜神等模拟器不会自动出现在 `adb devices`，扫描时会对已在监听的常见 adb 端口
（16384 系 / 7555 / 5555 / 62001 …）补一次 `adb connect`。

Android 列表来自常驻 `adb track-devices` 监听（优先 `host:track-devices-l`，保留型号信息）。
RPC 立即读取各来源的当前快照；分辨率、多屏 `dumpsys`、模拟器补连与 iOS/macOS 扫描均在后台执行，
完成后推 `device.list.changed`。
首次快照到达前列表可以暂时为空；未授权/离线状态会照常显示。手动刷新或切回窗口会请求后台更新多屏详情，
因为 MuMu 标签页的增删不会产生设备上下线事件。同一设备的并发详情查询合并，短时间重复刷新复用结果。
`pendingAndroidSerials` 列出首次多屏详情尚未就绪的设备；这些设备暂未列出附屏时，界面保留活会话，
等后台详情完成的通知后再判断窗口是否关闭。

- params：`{ "scan": true }`（`false` 时不扫描，直接返回空列表）
- result：

```json
{
  "devices": [
    {
      "id": "android:3387980",
      "uri": "Android:///?serial=3387980",
      "name": "OPPO A57",
      "kind": "android",
      "status": "discovered",
      "serial": "3387980",
      "model": "OPPO_A57",
      "product": "A57",
      "resolution": [720, 1280],
      "error": null,
      "suggestedFix": null
    }
  ],
  "errors": [{ "provider": "android", "message": "adb 列表获取失败: ..." }],
  "pendingAndroidSerials": []
}
```

约定：

- `kind`：`android` / `emulator` / `windows` / `mock` / `remote`（模拟器按串口名与型号特征判定）
- `status`：`discovered` / `connected` / `failed`；**不可用设备也要返回**，
  并带上 `error` + `suggestedFix`（UI 要显示"能照做"的修复建议）
- `resolution` 可能为 `null`（未授权/离线设备读不到），UI 必须能显示 `—`
- **绝不抛异常**：单个来源失败只进 `errors`，其它来源照常返回
- `id` 只由平台 + serial 决定，跨扫描稳定（UI 靠它做选中与记忆）；
  **多屏设备**的附屏再加物理屏 id（`android:<serial>:<physical-id>`，见下面「Android 多屏」）

### `engine.shutdown`

优雅退出。返回后进程会结束；前端通常在 `engine_stop` 之前调用它。

- params：`{}`
- result：`{ "ok": true }`

## 3.5 帧通道（不走 stdio）

`engine.frame` 的 **JPEG 不在 JSON 里**：引擎把它以原始字节写进一个 unix socket
（环境变量 `GAMEPILOT_FRAME_SOCKET`，由 Rust 桥创建并传入），host 侧读取后缓存，
前端用命令 `engine_frame` 按需取原始字节。

为什么这么做：两台设备按 15fps 推 60~143KB 的 JPEG，base64 后是 **2.4MB/s 的 JSON 行**。
和控制消息共用 stdout 时，RPC 响应会排在几万行帧后面，表现为
"界面卡在 connecting、一帧都收不到"，应用整体卡顿。

改造后：控制通道约 **17KB/5s**，RPC 往返 ~0ms。

帧格式（unix socket，循环）：

```
[idLen u8][deviceId][jpegLen u32 BE][jpeg bytes]
```

- 引擎侧队列满时**丢帧**而不是阻塞截图/识别循环（状态机不能因为界面慢而停）
- 没有这条通道时（单测、非 unix）自动退回"base64 塞在 `engine.frame` 通知里"

## 4. 通知表（引擎 → 前端）

| 方法 | 状态 | 说明 |
|---|---|---|
| `engine.ready` | ✅ | 引擎启动完成（握手）。params：`version` / `protocol` / `pid` / `methods` |
| `device.connecting` | ✅ | 连接阶段变化：`deviceId, uri, phase`（`adb 连接中…` / `读取分辨率…`） |
| `device.list.changed` | ✅ | 设备上下线、授权状态或后台详情变化：`provider: "android" / "ios" / "macos" / "windows"`。界面重新读取列表；扫描中收到的变化合并成下一次刷新。 |
| `device.connected` | ✅ | **拿到首帧后**连接成功：`deviceId, uri, resolution, graph`，可带 `channel, linkNote, name, kind` |
| `device.disconnected` | ✅ | 主动断开：`deviceId` |
| `device.failed` | ✅ | 连接失败 / 连续三次截图失败：`deviceId, error`；截图失败可带 `channel, linkNote`，同一原因只通知一次 |
| `device.capture.paused` | ✅ | Windows 目标最小化且没有可采集画面：`deviceId`，保留连接。初次绑定此状态时，连接响应与 `device.connected` 可带 `capturePaused: true` |
| `device.recovered` | ✅ | 截图恢复或视频转 ADB 截图后出帧：`deviceId`，可带 `channel, linkNote` |
| `engine.frame` | ✅ | 每帧画面：`deviceId, index, ts, resolution, node, pending, tick, fps, captureMs, detections[], jpeg(base64)`。fps 是实际交付节奏；scrcpy 静止画面会复用上一帧与上次的 JPEG 编码。`detections[]` 每项：`label, rect[4], score, source, state, ambiguous, candidates?, class?, candidateClasses?, candidateScores?`（`label` 是识别器名/决策键；`ambiguous=true` = 有多个同分候选；`candidates` = 同一识别器的全部不同命中，只有一个命中时不出现；`class` / `candidateClasses` = AI 识别命中的模型类别名，后者与 `candidates` 对齐，模板/颜色/OCR 没有） |
| `engine.event` | ✅ | 状态机事件：`deviceId, seq, ts, type, node, edge, message`；旧客户端单事件模式 |
| `engine.events` | ✅ | 显式协商后的批量事件：`{ events: [engine.event 的完整 payload, …] }`；保持设备/工作流字段及顺序，每批最多 64 条，普通事件最多等待约 25ms；断点、错误、结束及生命周期通知唤醒发布器。 |
| `run.started` / `run.stopped` | ✅ | 运行控制：`deviceId` |
| `run.resumed` | ✅ | 断点暂停后继续 / 单步（`run.resume` / `run.step` 之后发）：`deviceId` |
| `ai.chat.event` | ✅ | AI 会话流式事件：`requestId, kind(delta/done/error), content, reasoning, finishReason, usage, toolCalls?, cancelled?` |
| `ai.stt.local.progress` | ✅ | 本地语音模型下载进度：`spec, state(downloading/ready/error), progress, error?` |
| `safety.stop` | ✅ | Esc×2 全局急停：`reason, stopped{workflows, policy, jev, backgroundTasks, aiChats}` |
| `safety.interrupt` | ✅ | 用户接管时中断 PC 前台自动化：`reason, stopped{workflows, policy, jev, backgroundTasks, aiChats}` |
| `voice.ptt` | ✅ | 全局按住说话快捷键（默认 Ctrl+Alt+Space）：`state: "down" | "up"` |
| `engine.log` | ✅ | 引擎侧结构化日志：`level`（DEBUG/INFO/WARNING/ERROR）、`logger`、`message`、`ts`。日志仍然照旧进 stderr；这条通知是给界面的「日志」抽屉用的（**限频**：同一条消息 200ms 内只发一次） |

> 帧推送限频；adb PNG 通道约 ~550ms/帧（~1.8fps）。
> UI 不要假设固定帧率。真实时投屏要等 scrcpy 通道（H.264，目标 30~60ms）。

### 语音直控与输入所有权

- 设置 → 语音：明确选择模型协议时默认直控，显式选择「后台 Agent」则保留旧路径。直控不创建后台任务，聊天插件命令是独立入口。文字启动不申请麦克风。
- 单工：`ai.chat` 的可选 `automationMode` 取 `fast`（流式纯文本动作，768 tokens）、`reflect`（低思考、非流式 JSON，6144）、`rescue`（无思考、非流式 JSON，512）、`prefill`（无思考、非流式、max_tokens=1，仅后台预热压缩后的前缀）。四个模式固定使用本次会话的同一个视觉模型，无 Agent tools。首轮不并发规划；每步一个界面动作，取新帧，最多 12 步一轮。带 GUI 动作的 done/answer 必须慢脑验收；纯非 GUI 的 say/done 直接回答，不调用慢脑；noop、escalate、错误、循环、12 步或等待上限才进入复核，继续时传回计划，单目标上限 36 轮。语音片段允许有限可逆准备（open/scroll/say 及目标明确时的 click/double_click），输入、提交、删除、完成仍被拒绝；运行中的语音片段会进入下一轮快脑/慢脑提示。仅在主动开启监听的会话中，空闲画面变化才触发模型探测；思考期间和空闲退避时的重要变化帧会本地归档。上下文预算按模型配置的上下文窗口（设置 → AI 模型，8192–1000000，缺省 32768）计算并压缩；压缩后的前缀在后台用 `prefill` 预热，失败不阻塞目标。
- `live.video.frame` `{deviceId, afterIndex?, afterTs?, timeoutMs?}` → `{image,index,ts,width,height}`：同一采集帧的 JPEG 和元数据，时间戳为 Unix 秒；严格超过指定时间及帧号。等待 0–600ms，缺省 600ms，直控使用 400ms；超时不重复旧动作。
- `live.video.start` / `live.video.push` / `live.video.interrupt` / `live.video.stop`：启动、推送音画、打断、结束会话。`dualBrain: true` 是兼容已有客户端的实时直控标记。事件走 `live.video.event`。不下发委派或任务管理工具，不请求 HTTP 复核。Google Live 直控支持仅音频块，画面独立节流；小钢炮仍按一秒音画单元发送。OpenAI Realtime 使用独立适配器：`api.openai.com` 或自定义网关的 `gpt*realtime` 模型会路由到它；设置 → 语音 → 协议选择「OpenAI Realtime」时默认 `https://api.openai.com/v1` + `gpt-realtime`。桌面 16k 麦克风 Float32 重采样为 24k PCM16 输入，输出按 24k PCM16 播放；`gpt-realtime` 使用 GA 会话参数，`gpt-4o-realtime-preview` 使用旧版参数和 `OpenAI-Beta` 请求头；采集帧在语音开始或文字回合时随用户消息发送；工具调用沿用原生 FC；`response.done` 发出 `turn_completed`。
- `live.video.instruction` `{sessionId,text,frameBase64?}`：携当前设备画面开始新的文字目标。`live.video.continue` `{sessionId,frameBase64,prompt}`：等待本轮工具回执后，只有做过界面动作且未结束时才携更新画面请求同一实时模型继续。`say` 显示回复，`done` / `noop` 结束目标。Google 以完整用户回合发送，ModelBest 在后续音画单元消费；OpenAI Realtime 用 `conversation.item.create` + `response.create` 发送，直控模式下工具回执只回填 `function_call_output`，由下一次 `continue`/`instruction` 触发新回复，普通双工模式则自动补 `response.create`。最多 36 个模型回合。
- `live.video.push_frame`、`live.video.brain_notice` 为原客户端保留，当前直控不借助慢脑提示推进实时会话。
- 单工持久时间轴：`automation.history.append` `{sessionId, events:[{kind, text, ts?, frames?:[{dataUrl, index, ts, width?, height?}]}]}` → `{appended, lastId}`。`automation.history.recall` `{sessionId, query:{fromTs?, toTs?, fromSeq?, toSeq?, fromTurn?, toTurn?, keyword?, limit?, maxFrames?}}` → `{events:[{id,kind,text,ts,frames?}], frames:[{dataUrl,index,ts,width?,height?}], text}`。时间戳均为毫秒（帧自身仍为采集秒）；`turns` 是事件 id 闭区间，`seq` 是帧 index 闭区间；默认取最后 24 条事件、8 张帧，上限 200 条/64 张；命令、脚本或任意路径都不是查询参数。慢脑的 `recall_history last 5m`、`turns 1-3`、`seq 2-8` 优先读持久历史，读不到再回退当前内存窗口。文件在 `GAMEPILOT_HISTORY_DIR`（未设置时为配置目录下 `automation-history/`）：`events.jsonl` 追加写、`history.txt` 人类可读、`frames/` 存 JPEG/PNG；只裁剪最旧帧（默认 4000 帧 / 1GiB / 至少保留 64，可用 `GAMEPILOT_HISTORY_MAX_FRAMES`、`GAMEPILOT_HISTORY_MAX_BYTES`、`GAMEPILOT_HISTORY_MIN_KEEP` 调整），事件不删除。写入失败只降级为内存回看，不影响设备操作。
- 双工常规设备操作直连执行，不委派 Agent：`android_key`（back/home/recents/menu/volume_up/volume_down/volume_mute/power）、`android_launch_app`（按应用名或包名启动已安装 Android 应用）、`ios_key`（home/lock/volume_up/volume_down/mute/siri）、`swipe_direction`（up/down/left/right）、`windows_shortcut`（显示桌面/任务视图/切换或关闭窗口/资源管理器/运行/设置/锁屏/搜索/任务管理器/截图/复制粘贴等）、`macos_shortcut`（聚焦搜索/切换应用/关闭退出/复制粘贴/锁屏/截图/调度中心等）、`mouse_scroll`（Windows/macOS 窗口滚轮，direction 为 up/down）。默认模式下直连只用于用户完整目标本身就是一个动作；需要进入应用/系统继续操作（例如换壁纸、改亮度、连 Wi-Fi）时，第一步就由 `delegate_task` 交给 Agent，不先自行打开应用。启用 `dualBrain` 后，实时模型按动作后的新画面逐轮推进；工具列表移除 `delegate_task` / `task_control`，需要后台 Agent 时切回普通双工。
- `device.scroll` `{deviceId, x, y, deltaX?, deltaY, owner?}`：在归一化窗口坐标处滚动鼠标滚轮，`deltaY` 为正向上滚；Windows 使用窗口消息或 SendInput，macOS 使用 CGEvent 滚动事件。右键点击复用 `device.tap` 的 `button: "right"`（Windows/macOS 均支持）。
- `delegate_task` 的 `mode` 为 `queue`（空闲启动、忙时排队）、`steer`（引导当前任务）、`replace`（取消并等待旧任务收尾后执行）。引导或替换运行中的 Agent 任务须传当前任务的 `task_id`。旧调用缺少 `mode` 时按 `queue` 处理。在 Agent 运行期间，设备直控不能隐式抢占它。
- `live.video.tool_result` 每次工具调用只回填一次：委派返回 `taskId` 和 `running` / `queued` / `steering` / `replacing`。进度及队列状态通过 `task_control(status)` 查；其余操作是 `pause` / `resume` / `stop`。插话不停止后台 Agent，明确停止或挂断则阻止该通话的后续任务自动启动。
- `live.video.task_outcome` `{sessionId, taskId, status: completed|failed, result}`：后台执行收尾后向当前通话发送独立通知，传最终答复而不重发工具回执。MiniCPM-o FC v5 用 `input.standalone_event`，Gemini Live 用 `realtimeInput.text`，OpenAI Realtime 用 `conversation.item.create` + `response.create`。双工模型转述实际结果及待确认的问题，不继续操作；取消或挂断后不发送，回传失败时在当前通话字幕保留结果。
- `device.keyboard.hold` `{deviceId, owner, op, keys}` → `{heldKeys}`。Windows 双工控制使用已获取的 AI 租约。down 追加，up 部分释放，set 替换整组（空数组全部释放），heartbeat 携带空数组只续租。每秒续租；超过 5 秒未续租、失去前台焦点、接管或结束时释放按键。
- `device.control.acquire` `{deviceId, owner, pointerSession?}` → `{ok:true}`。工具输入所有者和跨工具鼠标会话分别使用独立的 `agent:<UUID>`。Windows 前台模式在首次移动时保存系统指针，桌面应用仍优先 UIA。
- `device.control.cancel` `{deviceId, owner}` → `{ok:true}`。只唤醒对应所有者的可取消等待；`device.control.release` 同参，负责收尾和释放，之后才允许新任务操作。
- `device.control.pointer.end` `{deviceId, owner: pointerSession}` → `{ok:true}`。仅匹配当前控制会话才归位，用户接管后不归位。手动接管通知为 `safety.interrupt`，含 `reason: manual_input`、`deviceId`、`takenOver`。
- `agent.run` 可选 `owner` 只能指向当前有效的 AI 输入租约。双工委派的动作批次复用该租约和取消信号，按 `agent.tasks` 中的任务编号等待退出；`agent.cancel` 只取消指定 `taskId`。不传 owner 的独立后台任务仍按原有方式运行。进度通知为 `agent.event`。
- `device.point` `{deviceId, x, y}` → 桌面物理像素坐标 `{x,y}`，不注入输入。

### `ai.chat` / `ai.chat.cancel` / `ai.models` / `ai.stt`

- `ai.chat` `{requestId, baseUrl, apiKey, model, messages, tools?, toolChoice?, reasoningEffort?, temperature?, maxTokens?}` → `{requestId}`；流式回复走 `ai.chat.event`。`reasoningEffort=off` 关闭思考（DeepSeek 官方端点发 `thinking.type=disabled`，其他兼容网关发 `reasoning_effort=none`）。
- `ai.chat.cancel` `{requestId}` → `{cancelled}`。
- `ai.models` `{baseUrl, apiKey}` → `{models}`。
- `ai.stt` `{baseUrl, apiKey, model, protocol?, language?, audioBase64}` → `{text, protocol, model, ms}`；音频不落盘，`protocol` 支持 `auto / openai / deepseek / chat`（`chat` 把 WAV 作为 `input_audio` 交给多模态对话模型听写）。
- `ai.stt.local.status` `{}` → `{models:[{spec, installed, sizeBytes, downloadedBytes}], runtimeAvailable}`：SenseVoiceSmall INT8 和 Silero VAD 的本地安装与校验状态。
- `ai.stt.local.install` `{spec}` → `{started, installed?, installing?}`：后台下载并校验 `sensevoice:int8`（SenseVoiceSmall INT8、词表、Silero VAD），进度走 `ai.stt.local.progress`（downloading → loading → ready / error）；`ai.stt` 的 `protocol=local` 不要求 Base URL / API Key。旧 `whisper:small` 和 `whisper:turbo` 本地标识映射到新模型。

高频通知的约定（CONVENTIONS §11.4）：必须限频或聚合，禁止把每一帧原样推给 UI。

`engine.events.subscribe` `{}` → `{ ok: true }`：客户端订阅完成后显式开启上述批量事件。未协商时仍发送 `engine.event`，旧客户端无需改动。事件发布器与执行线程分离，最多缓存 4096 条事件；持续积压达到上限时优先省略旧普通展示通知，并通过 `engine.log` 的 `droppedEvents` 明确告警（极端全关键事件洪水也维持容量并告警）；完整事件证据仍由独立 trace.jsonl 写入路径保存。停止不能等待 GUI 事件队列腾出空间。前端把普通步骤事件按约 50ms 一次批量写入最近 500 条事件缓冲，只发布最新高亮与循环进度；错误、断点、结束及停止状态不等待该视觉批次。

### `device.connect`

连接设备并启动截图循环（**已实现**）。

- params：`{ "uri": "Android:///?serial=3387980" }`；无真机时用 `Mock:///?width=640&height=360`
- result：`{ "deviceId", "resolution", "channel", "linkNote", "graph" }`
  - `channel`：`scrcpy`（H.264，解码 ~28fps，交付按界面需要、点击 0.1ms）。
    Android **只有这一条通道**：首帧拿不到、断流、控制 socket 断开都直接报错，
    由会话层报 `device.failed` 让界面重连，不降级到 adb 截图
  - `linkNote`：通道说明（含尺寸/屏号），界面底栏直接显示
- 响应与 `device.connected` 通知都在**真正拿到首帧后**才发；截屏循环最多等 20s，空屏不会先报成功
- URI 规则：scheme 大小写不敏感；**`serial` 始终按字符串处理**
  （纯数字序列号被转成 int 会进到 subprocess 的 argv 抛 TypeError，表现为截图静默回退、慢 3 倍）

### `device.adb.restart`

- 参数：`{}`；响应：`{ "ok": true, "adbPath": "…/adb", "disconnectedDeviceIds": ["android:…"] }`。
- 使用 `android._adb_binary()` 解析的同一份 ADB，依次运行 `kill-server` / `start-server`；捕获全部子进程输出，不写入 RPC stdout。
- 目标与 Android 发现一致：`ANDROID_ADB_SERVER_HOST`（默认 `127.0.0.1`）、`ANDROID_ADB_SERVER_PORT`（默认 `5037`），显式传入 `-H` / `-P`。远端不可达时不偷偷重启本机 ADB。
- 重启前通过会话管理器断开所有 Android 会话（包括附屏），停止其运行/截图并先发 `device.disconnected`；iOS、桌面窗口和模拟设备不受影响。不自动重连已断开的会话。
- 引擎内的重启、Android 连接、发现监听的自动启动及详情/探测操作共用生命周期锁，避免发现线程在 kill/start 之间自动拉起 ADB。其他程序不受此锁约束。
- 等锁最多 30s，单条 ADB 命令最多 10s，并受从请求开始计算的 30s 命令预算约束；会话清理沿用原有生命周期，不提供强制终止。失败返回含阶段、路径及超时/退出码/系统错误的 RPC error；已断开的会话不回滚，kill 失败不继续 start。

### `device.wireless.scan` / `connect` / `pair` / `enable`

Android 无线调试（adb over Wi-Fi）：命令走 `android._adb_binary()` 与和发现相同的 `-H`/`-P` 端点，不写 RPC stdout。

- `device.wireless.scan` `{}` → `{ "services": [{ "name", "service", "address", "pairing", "connect" }], "supported": true, "error": null }`。
  服务来自 `adb mdns services`：`_adb-tls-connect._tcp` 已配对、可直接连；`_adb-tls-pairing._tcp` 是配对端口。
  adb 太旧（`mdns` 命令不可用）时返回 `supported: false` 与原命令输出，前端退回手动地址。
- `device.wireless.connect` `{address}` → `{ "ok": true, "address": "192.168.1.5:5555", "message": "connected to …" }`。
  `address` 缺端口时按 5555；`ok` 以 adb 输出 `connected to` / `already connected to` 为准。
- `device.wireless.pair` `{address,code}` → `{ "ok", "address", "message" }`。`address` 必须是**配对端口**（手机「无线调试 → 使用配对码配对设备」里显示的那个），`code` 为 4–8 位数字。
- `device.wireless.enable` `{serial,port?}`（默认 5555）→ `{ "ok", "address", "message" }`。
  顺序：读设备 Wi-Fi IP（`ip route` / `ip addr show wlan0`，读不到直接失败）→ `adb -s <serial> tcpip <port>` → 重试 `adb connect <ip>:<port>`。
  成功后 USB 仍可用，拔线后按返回地址无线连接；不自动创建投屏会话。
- 命令超时 15s；地址只接受 `主机[:端口]`，非法输入（如 `-l`）直接报错，不会进 argv。

### `device.disconnect` / `device.status`

- `device.disconnect`：`{ deviceId }` → `{ ok: true }`（停止截图循环并释放设备）
- `device.status`：`{ deviceId }` →

```json
{
  "deviceId": "android:3387980",
  "running": true,
  "index": 128, "fps": 14.2, "fpsLimit": 8.0, "captureMs": 0.3,
  "channel": "scrcpy", "linkNote": "scrcpy 720×1280", "linkFps": 27.8,
  "node": "home", "pending": null, "tick": 42,
  "stats": { "ticks": 42, "actions": 3, "transitions": 1, "failed": 0, "recoveries": 0 },
  "graph": { "…": "DESIGN.md §7 的状态图" }
}
```

- `fpsLimit`：引擎截图/识别循环的**目标上限**（Android 等默认 8fps；Windows 窗口设备 20fps —
  WGC 单帧约 3ms，8fps 会白等）。界面实际收多少帧仍由 `device.stream` 决定。

### `graph.get` / `graph.save`

**工作流属于磁盘目录，不属于设备**：`deviceId` 一律**可选**。

磁盘上一个工作流拆成 `workflow.json` 清单（type / defaults / recognizers / variables）+
按类型内容文件（流程 `graph.json`：flow / nodes / edges；行为树 `policy.json`；Jev `jev.json`），
见 [WORKSPACE-CONTRACT §1](./WORKSPACE-CONTRACT.md)。RPC 仍然只收发**合并文档**：

- `graph.get`：`{}` → 当前工作流的**合并文档**（清单 + 内容文件合并；**没连设备也能读**，画布就用它）；
  合并文档带顶层 `type` 回显（类型真源是清单的 `type`）。
  `{ deviceId }` → 那台设备会话里的那份（带它的运行态），老调用方仍然可用
- `graph.save`：`{ graph }` → **校验后**落盘，并让**所有已连接会话热重载**
  （各自当前节点与运行态保留）—— 所以在 A 设备上录的流程，B 设备连上就能跑；
  落盘会拆回 `workflow.json` 清单 + 按类型内容文件（流程写 `graph.json`）。
  **清单一定会写**；payload 没有 `flow` / `nodes` / `edges` 时内容文件会被删掉
  （所以行为树 / Jev 工作流目录里不会出现 `graph.json`）。已有工作流的类型以清单
  `type` 为准：`graph.save` **不会改变**已有工作流的类型。
  `{ deviceId, graph }` → 只写那台设备会话那份（兼容旧路径）
- 校验失败返回 `-32603`，错误信息指明是哪个节点/边/识别器的问题
- 没有当前工作流时报「还没有选择脚本（工作流）」，不会悄悄写到引擎的 cwd

### `policy.get` / `policy.save` / `policy.validate`（策略树）

**策略树属于工作流，不属于设备**：文件是 `<工作流目录>/policy.json`，与工作流清单
`workflow.json` 平级（行为树工作流没有 `graph.json`；`graph.save` 也不碰它）。

- `policy.get`：`{}` → 当前工作流；`{ deviceId }`（已连接）→ 那台设备当前打开的工作流；
  `{ workflowRoot }` → 指定目录（切目录后迟到的保存/读取仍写原目录，前端编辑器带这个参数）。
  result：`{ exists, path, policy }`；没选工作流时 `exists=false`、`path=""`、`policy=null`
- `policy.save`：`{ policy, workflowRoot? }` → 规范化后**原子写盘**（同目录临时文件 + 替换），
  result：`{ ok, path, policy }`（`policy` 是落盘的规范化文档）。`workflowRoot` 必须是已有清单的
  工作流目录，否则中文报错。**类型绑在文件上**：当前工作流清单的 `type` 不是 `policy` 时拒绝保存
  （「这个工作流是「流程」类型，不能保存行为树配置」），不会把 `policy.json` 写进流程 / Jev 工作流。
  **存储层允许草稿**（结构没搭完 / 参数没配全，编辑器实时保存用），
  只拦数据本身损坏（非对象、未知字段、非法 `id`/`type`、重复 `id`、超深/超量），此时返回 `-32603`，
  磁盘上的旧文件原样保留；旧文件本身读不回来时**拒绝覆盖**
- `policy.validate`：`{ policy }` → `{ ok, errors }`，纯校验、不落盘（完整可运行性校验，草稿会有 errors）

```json
{
  "version": 1,
  "name": "战斗策略",
  "root": {
    "id": "root",
    "type": "root",
    "children": [
      {
        "id": "root_fallback",
        "type": "selector",
        "children": [
          {
            "id": "dodge",
            "type": "skill",
            "claim": ["input.pointer"],
            "params": {"action": {"type": "tap", "x": 0.5, "y": 0.5}}
          },
          {
            "id": "attack",
            "type": "sequence",
            "children": [{"id": "hit", "type": "skill", "params": {"action": {"type": "key", "value": "j"}}}]
          }
        ]
      }
    ]
  }
}
```

- 根类型 `root`：透明入口（对齐 Unreal 的 Root），`children` **恰好 1 个**，只能出现在文档顶层；
  旧文件的根是普通节点（如 `selector`）仍可读取/运行，前端打开时会自动包一层 `root` 并保存一次。
- 节点类型：组合 `sequence` / `selector` / `parallel` / `random_selector`（`children` 至少 1 个）、
  `guard`（`children` 至少 2 个：第一个是条件，其余按顺序执行）；装饰 `retry` / `timeout` /
  `cooldown` / `delay` / `until` / `inverter`（有且只有 1 个 `children`）；叶子 `compare` / `skill`
  （不能有 `children`，`params` 由运行时解释；旧写法 `condition` 会规范成 `compare`）
- `inverter` 把子节点的成功/失败对调；`until` 反复重试子节点直到成功（`params.max_iterations`
  整数 0..10000，0=不限，默认 0）；`delay` 首次进入先等 `params.seconds`（>0，默认 1）；
  `random_selector` 每拍随机顺序执行选择器语义；`guard` 先判第一个子节点，成立后再顺序执行其余子节点
- 节点可选 `label`（显示名）、`claim`（资源声明，字符串数组）与 `priority`（整数 -1000..1000，
  默认 0）。`priority` 决定同级执行顺序：`sequence` / `selector` / `random_selector` 的全部子节点
  按数值从大到小稳定排序；`guard` 的条件（第一个子节点）固定第一位、只排执行体；
  `parallel` / 装饰器 / 叶子不参与排序。运行限制：`claim` 只能写在
  `skill` 叶子上（组合/装饰节点声明会在 `policy.run.start` 被明确拒绝）；两个 skill 若位于
  同一 `parallel` 的不同分支且声明同一个 key，也会在 start 被拒绝（单设备串行输入闸门无法仲裁）
- 装饰器参数（两种单位都收，**不跨单位改写**）：`retry` 的 `max_retries`（或运行时写法
  `retries`，整数 ≥0，二选一）、`retry_interval_ms`（毫秒 ≥0）、`cooldown`（秒，≥0）；
  `timeout` 的 `timeout_ms`（毫秒整数 >0）或 `seconds`（秒 >0）；`cooldown` 的
  `cooldown_ms`（毫秒整数 ≥0）或 `seconds`（秒 ≥0）。camelCase 别名
  （`maxRetries` / `timeoutMs` / `cooldownMs` / `retryIntervalMs`）落盘统一成 snake_case
- `compare` 叶子参数：旧写法 `{key, op?, value?}` 继续支持；多图写法
  `{items: [{key, op?, value?}, ...], mode?: "all" | "any"}`。`items` 必须非空，每项 `key`
  必填、`op` 默认 `exists`（可选 `eq/ne/lt/le/gt/ge/contains/exists`）、`value` 可选；
  `mode` 默认 `all`（全部为真才通过），`any` 任一为真即通过。空 `items` 判失败，
  比较值类型不匹配也判失败（与旧单键写法一致）
- 也接受运行时（`core/policy_model.build_policy`）直接给的**裸节点树**（顶层就是 `type`）：
  会包成 `{version: 1, root}` 文档再落盘
- 校验分两档：`policy.save` / `policy.get` 用**草稿档**（只拦数据损坏，允许结构没搭完的草稿）；
  `policy.validate` 与 `policy.run.start` 用**完整档**（未知字段、重复 `id`、非法 `type`、
  单位混写、嵌套超 64 层、节点超 2000 个、组合节点没子节点、参数缺字段/越界都报错）
- 读取时同样走草稿档，手改坏的文件会明确报错，而不是当成空策略；草稿能正常读回给编辑器

### `policy.run.start` / `policy.run.stop` / `policy.run.status`（策略运行）

策略运行时**属于设备**（`deviceId` 必填），与 `run.start`/`run.stop`（步骤链/状态机）
**双向互斥**：同一台设备同时只跑一种。运行前先 `policy.save` 落盘，`start` 读的是
工作流目录里**已保存**的 `policy.json`。

- `policy.run.start`：`{ deviceId, workflowRoot? }` → 开始连续运行（根节点返回终态后
  **下一拍自动复位继续**，直到 `policy.run.stop`）。**每拍节奏取工作流 defaults**：
  `tick_every_frames`（>1 = 每 N 个采集帧一拍，优先、最省资源）；否则 `tick_ms`
  （默认 200ms；0 = 每个采集帧都触发）。Root 是树入口，只负责定期触发 Tick 并把这一拍透传给顶层逻辑，
  间隔内的采集帧直接丢弃（不做识别/决策）。不传 `workflowRoot` 用该设备当前
  工作流。result 是 `status` 形状；该次命令被更晚的 stop 取代时多一个 `superseded: true`。
  **开始前做完整可运行性校验**：结构没搭完的草稿会被拒绝并给出中文原因（不会跑旧版本）
- `policy.run.stop`：`{ deviceId, workflowRoot?, runId? }` → **先做命令代际检查**（旧 stop
  不能杀新 run），再按 `workflowRoot` + 可选 `runId` 精确匹配；不匹配时原样返回当前 status
  （不会误停另一份工作流）。匹配后 halt 整树、取消执行中的动作并等 UP 收尾
- `policy.run.status`：`{ deviceId, workflowRoot? }` → 轮询用（不阻塞执行/生命周期锁；
  返回锁内提交的快照，`blackboard` 是深拷贝）

```jsonc
{
  "running": true,
  "workflowRoot": "…/甲/斗技",   // 真正在跑的那份（另一份在跑也照实返回，前端据此锁设备）
  "runId": "9f2c…",              // 每次 start 一个新的
  "status": "running",           // idle | running | stopped | error
  "error": null,                 // status=error 时的原因
  "blackboard": {"detections.ok": true, "scores.ok": 0.93, "coords.ok": [0.5, 0.5]},
  "nodes": {
    "root": {"status": "running", "ms": 3.2, "totalMs": 128.4, "error": null},
    "dodge": {"status": "idle", "ms": 0, "totalMs": 0, "error": null},
    "attack": {"status": "success", "ms": 1.1, "totalMs": 41.7, "error": null}
  }
}
```

- `nodes` 是**扁平** `Record<nodeId, {status, ms, totalMs, error}>`（不嵌套）：
  `status` = `idle|running|success|failure`；`ms` 是最近一拍该节点 tick 自身耗时（含子树，毫秒，
  1 位小数），`totalMs` 是本次 run 的累计耗时；`error` 是该节点最近一次 tick 抛出的异常文本
  （成功 tick 后清空）。只反映最近一拍的节点状态；不运行时为空对象
- 感知投影只认**投票后的 confirmed 命中**，键为 `detections.<label>` / `scores.<label>` /
  `coords.<label>`；**有歧义（同分多候选）的命中只投 `detections/scores` + `ambiguous.<label>`，
  不投 `coords`**（target 点击会明确报歧义，不猜）；每拍清掉不再命中的旧键
- 感知搜索范围沿用 `perceive` 默认 `region`（识别器录制区域）；策略当前**没有**逐步骤
  `search: full` 覆盖能力，不承诺全屏搜索
- 事件（走 `engine.event` 通道，都带 `deviceId` / `workflowRoot` / `seq` / `ts`；`seq` 用
  `TraceBuffer.next_seq()` 的会话级序列，跨 run 不重置）：
  `policy_started`、`policy_node_status`（`node` = 策略节点 id，`extra` 带 `status` /
  `ms` / `totalMs` / `error` / `runId`）、`policy_stopped`（`extra.runId`，错误时 `extra.error`）
- 安全语义：动作在独立可取消 worker 里执行，tick 只轮询（不会被一次滑动/长按阻塞）——
  `timeout`/`selector` 抢占能及时 halt；**串行输入闸门**保证旧动作没结束不会发新输入；
  `claim` 冲突在**发输入前**校验；`stop` 支持 `workflowRoot` + 可选 `runId` 精确匹配，
  不会误停另一份 root / 更晚的 run
- **手动输入接管 = 停止策略**（`policy_stopped` 说明原因），不保留"暂停再续跑"；
  策略与后台动作任务（`agent.run`）、步骤链/状态机 run 双向互斥
- 限制：`parallel` 里的多个动作叶子仍然**串行**执行（单设备只有一条输入通道），
  不要指望它们真正同时点；策略运行中不能手动单步（`input.runAction` 会被拒绝）

### `jev.get` / `jev.save` / `jev.test`（Jev 自动化配置）

**Jev 自动化属于工作流**：文件是 `<工作流目录>/jev.json`，与工作流清单 `workflow.json`
平级（Jev 工作流没有 `graph.json`；`graph.save` 也不碰它）。字段模型与前端 `apps/desktop/src/lib/jev/types.ts` 的 `JevAutomation` 一致。

- `jev.get`：`{}` → 当前工作流；`{ deviceId }`（已连接）→ 那台设备当前打开的工作流；
  `{ workflowRoot }` → 指定目录（切目录后迟到的保存/读取仍写原目录）。
  result：`{ exists, path, automation }`；没选工作流时 `exists=false`、`path=""`、
  `automation=null`。文件读不回来/校验失败**报错**（不伪造空配置）
- `jev.save`：`{ automation, workflowRoot? }` → 先校验再**原子写盘**，result `{ ok, path, automation }`。
  `workflowRoot` 必须是已有清单的工作流目录，否则中文报错。**类型绑在文件上**：当前工作流清单的
  `type` 不是 `jev` 时拒绝保存（「这个工作流是「流程」类型，不能保存 Jev 配置」），
  不会把 `jev.json` 写进流程 / 行为树工作流。
  校验失败报错且旧文件原样保留；旧文件本身读不回来时**拒绝覆盖**
- `jev.test`：`{ provider: { baseUrl, model, apiKey } }` → 发一个最小 `noul` 问题，
  result `{ ok, model, inputTokens, outputTokens }`

```jsonc
{
  "version": 1,
  "goal": "探索地图并击败敌人",
  "recognizers": ["enemy", "door"],       // 参与 state.elements 的识别器 label
  "intervalMs": 800,                      // 两次决策之间的最小间隔
  "confidence": 0.55,                     // choice 答案置信度下限
  "maxSteps": 200,
  "actions": [
    {"id": "hit", "label": "攻击", "kind": "tap",
     "target": {"kind": "fixed-label", "label": "enemy"}},   // 或 fixed-point / answer
    {"id": "swap", "label": "交换两个格子", "kind": "swipe",
     "from": {"kind": "answer", "questionId": "from_cell"},
     "to": {"kind": "answer", "questionId": "to_cell"}},        // 也支持 fixed-point
    {"id": "walk", "label": "向上走", "kind": "swipe",
     "direction": {"kind": "fixed", "value": "up"},         // 或 answer
     "from": {"kind": "fixed-point", "x": 0.5, "y": 0.8}},  // 可选，缺省屏幕中心
    {"id": "wait", "label": "等一下", "kind": "wait", "ms": 500}
  ],
  "questions": [
    {"id": "danger", "type": "noul", "instructions": "画面危险吗？"},
    {"id": "target", "type": "choice", "instructions": "选一个目标",
     "options": {"kind": "elements"}},                        // 运行时用识别结果展开
    {"id": "from_cell", "type": "choice", "instructions": "选第一个格子",
     "options": {"kind": "elements"}},
    {"id": "to_cell", "type": "choice", "instructions": "选相邻的同色格子",
     "options": {"kind": "elements"}},
    {"id": "mood", "type": "choice", "instructions": "角色心情",
     "options": {"kind": "fixed", "items": [{"value": "happy", "label": "开心"}]}}
  ],
  "stop": {"questionId": "danger", "threshold": 0.8}          // 可选，只能引用 noul
}
```

- 校验严格：`version` 必须是 1；action/question 各自 `id` 唯一；`answer` 绑定只能引用
  存在的 **choice** 问题；`stop.questionId` 只能引用 **noul** 问题；`next_action` 是运行时
  保留 id（配置不得占用）；swipe 必须有 `direction` 或 `to`，`to.kind` 只能是
  `fixed-point` / `answer`；未知字段报错。`intervalMs` 1..600000、`confidence` 0..1、
  `maxSteps` 1..10000、`fixed-point` 坐标 0..1、`wait.ms` 1..600000
- `elements` 问题的选项由运行时用**当前确认命中**动态生成：`value` 是元素 id（`e1`…，
  最多 255 个），`label` 带元素标签与归一化坐标

### `jev.run.start` / `jev.run.stop` / `jev.run.status`（Jev 运行）

Jev 运行时**属于设备**（`deviceId` 必填），与 `policy.run.*`、`run.start`/`run.stop`
（步骤链/状态机）以及后台动作任务**互斥**：同一台设备同时只跑一种。

- `jev.run.start`：`{ deviceId, workflowRoot?, provider: { baseUrl, model, apiKey } }` →
  读该工作流**已保存**的 `jev.json` 并开始连续决策；result 是 `JevRunStatus`。
  `provider` **只在内存里使用**：不落盘、不写日志、不在 status/事件/响应里回传；
  该次命令被更晚的 stop 取代时多一个 `superseded: true`
- `jev.run.stop`：`{ deviceId, workflowRoot?, runId? }` → **先做命令代际检查**（旧 stop 不能
  取消新 run），再按 root + 可选 `runId` 精确匹配；匹配后停止调度、取消执行中的动作并等
  设备输入收尾。收尾未确认时 `status=error` 且禁止再次启动
- `jev.run.status`：`{ deviceId, workflowRoot? }` → 轮询用（不阻塞执行锁）

```jsonc
{
  "running": true,
  "workflowRoot": "…/甲/斗技",   // 真正在跑的那份（另一份在跑也照实返回，前端据此锁设备）
  "runId": "9f2c…",              // 每次 start 一个新的
  "status": "running",           // idle | running | stopped | error
  "step": 3,                     // 已完成的决策轮数
  "error": null                  // status=error 时的原因
}
```

决策请求 / 响应（TypeSafe System One 形状）：

```jsonc
// POST {provider.baseUrl}，Authorization: Bearer <apiKey>，超时 15s
{
  "model": "jev-model",
  "state": {
    "goal": "探索地图并击败敌人",
    "step": 3,
    "elements": [{"id": "e1", "label": "enemy", "x": 0.25, "y": 0.35, "score": 0.92}],
    // 同一识别器在一帧里有多个命中时，每个命中各占一条（消消乐棋盘 49 格 → 49 条）
    "last_action": {"id": "hit", "label": "攻击", "result": "success"}  // 首轮为 null
  },
  "questions": {
    "next_action": {"type": "choice", "instructions": "选择下一步要执行的动作。",
                    "criteria": {"hit": "攻击", "walk": "向上走"}},
    "danger": {"type": "noul", "instructions": "画面危险吗？"}
  }
}
// 响应（TypeSafe 形状；解析器也兼容 answers 列表 / value-answer 等旧写法）
{
  "model": "jev-model",
  "answers": {
    "next_action": {"type": "choice", "choice": "hit", "confidence": 0.92,
                    "probabilities": {"hit": 0.92, "walk": 0.08}}
  },
  "usage": {"input_tokens": 120, "output_tokens": 8}
}
```

- **`questions` 必须是字典**（`questionId → {type, instructions, criteria}`），不是数组：
  服务端 `DecisionsRequestBody` 按 key 取问题；`next_action` / 各问题 id 就是字典的 key。
  本仓库内部配置（`jev.json`）仍用数组和 `options: [{value,label}]`，发请求时按 id 转成字典，
  并把 `options` 转成 TypeSafe 的 `criteria` 映射（key = 选项值）
- **每台设备一个 Jev run**；HTTP 请求在独立 worker 线程里执行（慢网关不阻塞帧循环），
  同一时刻只允许一个在途决策。`intervalMs` 是两次决策之间的最小间隔
- `actions` 多于一个时自动追加 `next_action`（choice，选项 = 动作 id/label）；只有一个动作
  且**没有其它问题**时也补一个单选项 `next_action`（服务端要求 questions 至少 1 个）；
  只有一个动作且已有其它问题时不再重复问动作。choice `elements` 问题按当前元素展开，
  `noul` 原样发出
- 答案置信度低于 `confidence` → 不执行动作（`state.last_action.result = low_confidence`），
  等下一轮；`answer` 绑定会按**发出这次决策时的元素快照**解析：值必须是元素 id（tap 的
  target、swipe 的方向），找不到元素记 `no_target` 并写进下一轮 `state.last_action`
- 动作复用策略树的 `PolicySkillExecutor`（tap/swipe/delay）：**串行输入闸门 + 可取消
  worker**，tick 只轮询，不会被一次滑动/长按阻塞；不另起设备输入通道
- 停止条件：stop 问题概率 ≥ threshold、达到 `maxSteps`、用户 `jev.run.stop`、
  **手动输入接管**、设备断开；停止后发 `jev_stopped`（`message` 说明原因，错误时
  `extra.error`；收尾未确认时 `extra.gateBlocked=true` 且禁止重启）
- 事件（走 `engine.event` 通道，都带 `deviceId` / `workflowRoot` / `extra.runId` /
  `seq` / `ts`；`seq` 用 `TraceBuffer.next_seq()` 的会话级序列）：
  - `jev_started`：Jev 开始运行
  - `jev_decision`：发出一次决策（`extra.step` / `extra.questionIds` / `extra.elementIds`）
  - `jev_answer`：收到答案（`extra.answers` / `extra.confidence` / `extra.usage`）
  - `jev_action`：动作结束或被跳过（`extra.action` / `extra.result`：
    `success | failure | low_confidence | unknown_action | no_answer | no_target | no_action`）
  - `jev_stopped`：运行结束（`message` 是原因）



从**当前帧**裁剪模板 → 落盘 `templates/<label>.png` → 注册识别器（可选建节点/边）→ 写回清单与内容文件（识别器进 `workflow.json`，节点/边进 `graph.json`）。

```json
{
  "deviceId": "android:3387980",
  "rect": [0.35, 0.40, 0.30, 0.12],
  "label": "center",
  "threshold": 0.8,
  "nodeId": "home", "nodeName": "首页",
  "allocateNodeId": false,
  "asEnter": true, "asActionTarget": true,
  "search": "region"
}
```

- `search`（可选，恒为 `region`）：模板只记录录制区域。
  - 搜索范围**不挂在模板上**，由步骤的 `params.search` 决定（见 `recognizer.search` 一节）。
  - 新录制不再写 `"search": "full"`；老内容文件（`graph.json`）里残留的该字段也不再参与识别，
    一律按步骤配置（没配就是 `region`）。
- `allocateNodeId: true` = 「这是**新**界面，id 由引擎分配」：界面上的 `nodeId` 是本地序号
  （`node_1`、`node_2`…），应用一重启就从 1 重新数，传下来必然撞上**上一次会话**建的界面 ——
  引擎按 id 取到那个老节点，用户看到的是"我新录的界面变成了老界面"。走这条路时忽略传下来的 `nodeId`
- result：`{ "label", "mode": "template" | "color", "search": "region" | "full", "template", "rect", "nodeId", "graph" }`
  （`nodeId` = 这次模板挂到了哪个界面上，可能是引擎刚分配的；纯色降级时 `search` 恒为 `region`）
- **纯色区域自动降级成颜色识别器**（`mode: "color"`）：纯色模板在归一化互相关里是退化的，
  会在画面任意位置给满分；宁可换算法也不报假命中。颜色识别不支持整帧搜索，`search` 被忽略
- 设备还没出帧时报「还没有可用画面」，不会写出空模板

### `record.ocr`

框一块区域 + 填要认的字 → 注册 OCR 识别器（可选建节点/边）。**不裁模板图**，但照样存一张
`templates/<label>.png` 作证据（"这段文字对应屏幕哪块"），删识别器时一起清。

```json
{
  "deviceId": "android:3387980",
  "rect": [0.72, 0.08, 0.22, 0.05],
  "label": "金币",
  "text": "金币",
  "mode": "contains",
  "threshold": 0.6,
  "nodeId": "home", "nodeName": "首页",
  "asEnter": true, "asActionTarget": true,
  "search": "region"
}
```

- `text`（必填）：要识别的文字；空字符串报「OCR 识别器要填写「要识别的文字」」
- `mode`（可选，默认 `contains`）：`contains` 包含即命中 / `equals` 整段完全相等 / `regex` 正则
  （正则只给手改 `workflow.json` 清单用，界面只暴露前两种；正则写错在加载时报错）
- `threshold`（可选，默认 `0.6`）：OCR 置信度下限。比模板的 0.82 低 —— 识别模型自带噪声
- `search`：恒为 `region`（OCR 只在 `roi` 里读字，不支持整帧）
- result：`{ "label", "mode": "ocr", "search", "template", "rect", "nodeId", "graph" }`
- 写进 spec 的形状：

```json
{ "金币": { "type": "ocr", "text": "金币", "mode": "contains", "threshold": 0.6, "roi": [0.72, 0.08, 0.22, 0.05] } }
```

**运行时怎么工作（重要）**：OCR 一次要 100ms~1s，采集循环只有 8~28fps，所以识别器是
「提交一次推理 → 先用上一帧的结果」。同一时刻只有一个任务在跑；结果超过 `max_age_frames`
（默认 3 帧）就丢弃（屏幕上那行字可能已经变了）。模型没下载/子进程失败时该识别器
**不命中**，错误会出现在 `last_error` 里，并作为等待超时的原因报出来：
`等待「金币」超时（20000ms）· 识别器报错：OCR 模型未就绪`。

### `recognizer.threshold`

`{ deviceId, label, threshold }` → 写回阈值并热重载（阈值滑块拖动时调用）。

### 多目标：同一识别器命中多个时点哪一个

模板在「全屏」搜索时经常一次命中一排相同目标（剑、金币、列表项）。步骤上的
`params.strategy` 决定点哪一个，缺省 `auto` 保持老行为：只有一个就点，同分歧义就失败、不猜。

| `strategy` | 语义 |
|---|---|
| `auto`（默认） | 最高分；出现同分歧义（`ambiguous`）时直接失败 |
| `nearest` | 离识别器 `roi` 中心最近 |
| `first` / `last` | 按「从上到下、从左到右」的第一个 / 最后一个 |
| `nth` | 阅读顺序第 N 个，N 写在 `params.index`（1 开始） |
| `leftmost` / `rightmost` / `topmost` / `bottommost` | 按屏幕坐标取极值 |
| `random` | 候选里随机一个 |
| `all` | 依次点击**这一帧**的全部候选（每个之间留 ~120ms 间隔）。候选来自同一帧：点完会消失或重排的界面（列表、网格）请改用「循环 + `nearest`」，否则后面的点会落在旧位置 |

适用于 `click` / `hold` 的图像定位；`wait` / `cond` 仍然只看"有没有命中"，不参与选点。
`engine.frame` 的 `detections[].candidates` 会给出全部候选框，界面按它画多个识别框；
动作事件的 `extra` 带 `strategy / candidates / picked`，排查"点到了第几个"直接看这三个字段。

### `recognizer.search`

`{ deviceId, label, search: "region" | "full" }` → `{ label, search }`

- 兼容旧引擎/旧脚本的遗留接口：仍然写 spec 的 `"search"` 字段，但**运行时不再读取**。
- 唯一生效的配置是步骤上的 `params.search`：`click` / `hold` / `wait` / `cond` 写
  `"region" | "full"`；不写就是 `region`。
- 引擎按当前步骤把范围传给 `perceive()`，同一拍里跨到范围不同的下一步会按需重识别。

### `recognizer.enabled`

`{ deviceId?, workflowRoot?, label, enabled: boolean }` → `{ label, enabled, graph }`。

- 素材列表每行的识别开关；`enabled` 写入对应识别器 spec，旧素材未写时默认启用。
- 关闭后不调用该识别器，不再产生命中，清除此标签已有的识别分数和确认状态；重新启用后使用新识别结果，不复用关闭前的缓存命中。
- 保留素材、示例图和步骤引用。运行中切换不重置执行指针或停止其他识别器；引用它的等待/点击会按原有未命中、超时规则处理，而不是跳过步骤。
- 无设备连接时仍可设置工作流的磁盘素材。界面传入点击时的 `workflowRoot`，避免切换工作流期间误改另一个同名素材；省略时兼容当前工作流。请求失败保留原开关状态并报错。

### `recognizer.create`

`{ deviceId, label, spec }` → `{ label, graph }`

- 不录模板、直接注册一个识别器（目前用于 `type: "yolo"` 的 AI 识别器）；
- `spec` 与 `workflow.json` 清单里的识别器 spec 同构，**示例优先**：
  `{ "type": "yolo", "examples": [{ "rect": [0.1,0.2,0.3,0.4], "label": "精英怪" }],
     "threshold": 0.3, "search": "region" }`
  - `rect` 是归一化坐标；引擎会把**当前画面**存成参考帧（`templates/<label>_aiN.png`），
    从示例算特征向量，之后找同类目标；
  - 文字类别（`classes`）是可选融合项，不需要时传空数组；
  - **固定类别模型（`fixed`）**：`examples` 为空，`classes` 写一个或多个权重类别名，命中任意一个都算这个识别器（输出标签仍是识别器名）；识别器名可以自由取，不要求等于类别名。
- 名称校验与 `recognizer.rename` 同一套；重名会被拒绝（`已经有同名识别器: ...`）。
- 落盘 + 热重载与录制流程一致，返回完整 graph，界面直接替换。

### `recognizer.detail` / `recognizer.update`

- `recognizer.detail` `{ deviceId?, label }` → `{ label, classes, threshold, search, imgsz, tile, tileSize, tileOverlap,
  examples: [{ rect, label, image(dataURL jpeg), width, height }] }`
  素材区预览/编辑用：读回 AI 识别器的参数和示例参考图（`classes` 供固定类别模式恢复勾选）。`deviceId` 对应已连接会话时读取该会话；
  省略、为空或设备未连接时读取当前工作流的磁盘素材，无需连接设备，不修改工作流。
- `recognizer.update` `{ deviceId, label, spec, newLabel? }` → `{ label, graph, refs? }`
  更新已有 AI 识别器：示例图有 `image` 就重写 `templates/<label>_aiN.png`，
  示例减少时清掉多余旧文件，随后落盘 + 热重载。
  - 可选 `newLabel` 在同一次保存里改名并级联更新步骤/节点引用（返回 `label` 是最终名字）。
    新名字冲突时在写模板前直接报错，磁盘和运行图都不改。
  - 示例没有 `image` 时按索引复用原有的模板路径，不按新名字重拼；改名不会移动模板文件。
  - 运行中允许修改：同一工作流的运行图原地更新识别器与引用，不重置执行指针或重新加载工作流。

### `recognizer.example`

`{ deviceId, label, rect }` → `{ label, examples, graph }`

- 给已有的 AI 识别器**追加一个示例框**（同一类多个示例取平均，比单框稳）；
- `rect` 是归一化框；`image`（可选，data URL）是**这个示例自己的冻结帧**，
  引擎按它存 `templates/<label>_aiN.png`（不传才用当前画面）；
- 只对 `type: "yolo"` 生效；每加一个示例都会重算一次类向量（下一帧生效）。
- 多个 `yolo` 识别器共用一个 worker：引擎把**最近活跃识别器**（`CONFIG_TTL_S`=120s 内提交过）
  的词表+示例取并集，一次性配置后长期复用；不会每帧在不同识别器的示例之间来回切换
  （那样每个示例都要重跑一次视觉向量，实测 14s 切换 8 次、CPU 版能慢到秒级）。
  每个识别器只取自己 `classes`/示例 `label` 命中的检测框。

### `yolo.warmup`

`{ }` → 同 `yolo.status` 的状态（后台拉起 worker、加载模型，不跑推理）。
界面打开 AI 识别弹窗时调用，让「未启动」尽快变成 `GPU` / `CPU`；失败只记进 `error`，不抛错。

### `yolo.models` / `yolo.model.set` / `yolo.model.add` / `model.remove`

- 模型类型只有一个来源：模型目录里的同名 `<name>.json` **登记表**（实现见
  `engine/src/gamepilot/core/yolo_models.py`）。`modelType` 只有两种语义：
  - `prompt`：提示模型，类别由识别器示例/文字提示定义（`classes` 恒为 `[]`，当前由 YOLOE 权重承载）；
  - `fixed`：固定类别模型，类别固定在权重里（`classes` 是权重类别名，训练产物属于这一类）。
  登记只由三条路径写入：训练注册（`fixed` + `classes`）、导入检查、以及 worker 加载权重后的
  类型/类别上报；**没有合法登记就是"未登记"（`registered: false`）**，引擎与前端都不得按
  文件名、空值或框架名兜底猜类型。旧版本写过的 `yoloe` / `detect` 在读取时单向迁移为
  `prompt` / `fixed`，不再写回旧值。
- `yolo.models` → `{ models: [文件名], details: {name: {...}}, model, dir, device }`：当前生效模型目录
  （装了组件就是组件 `models/`，开发态是引擎模型目录）。
  - 已登记：`{ name, registered: true, modelType, classes, sizeMb, metrics?, base?, createdAt?, source?, parent? }`
  - 未登记：`{ name, registered: false, sizeMb }`（**没有** `modelType` / `classes`）
  `parent` 来自增量训练的 `parentModel`（来源链，无则省略）。
- `yolo.model.set` `{ model }` → `{ models, model, dir, reloading: true, modelType, modelRegistered: true }`：
  切换默认权重。**未登记的模型会先在独立 CPU worker 里加载检查并写回登记**（可能需要数秒；
  检查失败不切换、当前选择不变），之后重启 worker，下一次推理时加载新模型（约 3–10 秒）；
  选择持久化在组件根目录 `model.json`。
- `yolo.model.add` `{ path }` → `{ added: [文件名], models }`：把本机 `.pt` 或
  **内含 `.pt` 的 `.zip`** 导入模型目录（zip 里的权重会平铺解压；只传路径，不走大文件上传）。
  导入的每个权重都会加载检查并登记；**任一检查失败就撤销这次导入**，不留未登记模型。
- `yolo.model.inspect` `{ model }` → `{ model, modelType, details }`：只加载该权重做一次检查并写回
  登记（未登记的模型可用它登记），**不切换当前模型**；检查失败报错且不改动登记。
- `model.remove` `{ name }` → `{ removed: true, models }`：删除 `<name>.pt` + 同名 `<name>.json`；
  **当前选中的模型拒绝删除**（报「先切换模型再删除」），未选中的导入/训练模型可删。

### `depth.status` / `depth.model.add` / `depth.estimate`（深度预览：截图 → 相对深度）

- 模型目录：`GAMEPILOT_DEPTH_MODEL_DIR`，否则 `<config_dir>/components/depth/`，放 `.onnx`（如 Depth Anything V2 Small）。
  配置目录里没有模型时回退仓库自带的 `engine/src/gamepilot/assets/depth/`（仅开发态；导入也写到实际生效的目录）。
- `depth.status` `{}` → `{ available, models, model }`：`available` = 引擎能导入 onnxruntime；`model` 为第一个模型或 `null`。
- `depth.model.add` `{ path }` → `{ added, available, models, model }`：复制本机 `.onnx` 进模型目录。
- `depth.estimate` `{ image: dataURL, model?, maxWidth?=320 (16..1024) }` →
  `{ width, height, depth, model, imageWidth, imageHeight }`：`width = min(maxWidth, imageWidth)`，高按原图比例；
  `depth` 是 base64 float32 小端、行优先，值域 0..1，**1 = 最近**（相对视差，不是米）。
  无模型 / 无 onnxruntime 报 RuntimeError；坏图片、非法或未知模型名报 ValueError。

### `recognizer.frames`

`{ deviceId, count? }` → `{ frames: [{ index, jpeg, width, height, ts }] }`

- 最近帧缓冲（旧 → 新，最多 20 帧，`jpeg` 是 base64）：AI 标注弹窗用来**前后翻帧**挑一帧最清楚的当参考；
- 只用于标注挑帧，**不参与实时检测**；实时检测永远用当前帧。

### `recognizer.frames.meta` / `recognizer.frame`

- `recognizer.frames.meta` `{ deviceId }` → `{ count, firstIndex, lastIndex, width, height, indices }`
  帧缓冲元信息（引擎默认保留 30 帧，可用 `GAMEPILOT_FRAME_HISTORY` 调整，
  总字节上限 `GAMEPILOT_FRAME_HISTORY_BYTES` 默认 512MB）；`indices` 是真实帧号列表（可能跳号），界面据此做进度条。
- `recognizer.frame` `{ deviceId, index, nearest? }` → `{ requestedIndex, index, jpeg(base64), width, height, ts }`
  按帧序号取单帧（回放用）。`nearest` 默认 `false`，保持精确匹配语义：帧已被滚出缓冲时报错；
  传 `true` 时退回缓冲里**帧号最接近**的一帧（比 `firstIndex` 还老 → `firstIndex`，比 `lastIndex`
  还新 → `lastIndex`，落在跳号空隙 → 绝对差最小的一帧），缓冲为空仍然报错。`requestedIndex`
  是调用方请求的帧号，`index` 是实际返回的帧号（精确命中时两者相等），界面据此容错播放。

### AI 弹窗录制（不受滚动预览缓冲限制）

- `recording.start` `{ deviceId }` → `{ recordingId, active, count, firstIndex, lastIndex }`：启动本次录制，每台设备同一时刻只能录制一段。
- `recording.stop` `{ deviceId, recordingId? }` → 同上：停止写入，录制仍可回放；停止后执行一次 `VACUUM` 回收删帧留下的空闲页（失败只记日志）。
- `recording.meta` `{ deviceId, recordingId, afterIndex?, limit? }` → `{ recordingId, active, count, firstIndex, lastIndex, indices, nextAfterIndex, hasMore }`：按帧号游标分页读取完整录制，不向 UI 一次传回整段视频。
- `recording.frameAt` `{ deviceId, recordingId, index }` → `{ requestedIndex, index, jpeg(base64), width, height, ts }`：严格返回这段录制中对应的帧，**不使用 nearest 替换画面**。
- `recording.thumbAt` `{ deviceId, recordingId, index, edge? }` → `{ requestedIndex, index, jpeg(base64), width, height }`：时间轴缩略图（长边默认 160 / JPEG q75，服务端磁盘缓存），只用于小格子，不替代 `recording.frameAt`。
- `recording.delete` `{ deviceId, recordingId }` → `{ ok: true }`：删除录制及临时磁盘数据。录制帧持续写入临时 SQLite 文件，没有帧数上限；会话断开时也会清理临时录制。
- `recording.dropFrames` `{ deviceId, recordingId, indices }` → `{ recordingId, removed, count, firstIndex, lastIndex, indices }`：删除选中的一段帧（未知帧号忽略、幂等），返回删除后按升序剩余的全部帧号；正在录制的那一段拒绝删除。删除后执行一次 `VACUUM` 回收空闲页（例如 159MB 的录制删帧后可回到 15MB 量级）；`VACUUM` 失败只记日志，不影响删除结果。

### 画面栏截图与 MP4 录制

- `recording.screenshot` `{ deviceId, path }` → `{ path, width, height, bytes }`：把当前最新画面写成 PNG 到 `path`（父目录不存在时创建，临时文件 + 原子替换）。没有最新帧时报「当前没有可保存的画面」。
- `recording.video.start` `{ deviceId, path, fps? }` → `{ active, path, fps, frames, elapsedMs, error }`：开始把设备画面编码为 H.264 MP4（`fps` 默认 15，允许 5..30）；每台设备同一时刻只允许一段。输出按真实时间补齐/跳帧，会话断开时自动收尾。
- `recording.video.stop` `{ deviceId }` → 同上并带 `durationMs`：停止当前录屏并刷出尾帧；不足一帧会删除临时文件并返回 `error`。
- `recording.video.status` `{ deviceId }` → `{ active, path, fps, frames, elapsedMs, error }`：只读查询当前录屏状态，供重挂画面栏后恢复录制按钮。

### `recording.thumbAt`（时间轴缩略图）

`{ deviceId, recordingId, index, edge? }` → `{ requestedIndex, index, jpeg(base64), width, height }`

- `edge`：缩略图长边像素，默认 `160`，允许 `32..512`，短边按原比例缩放；JPEG q75。
- `index` 是实际返回的帧号，精确命中时等于 `requestedIndex`，不做 nearest 替换；不存在的帧报「录屏中不存在第 N 帧」。
- 首次生成后缓存到 `<config>/recording-thumbs/<recordingId>/<edge>/<index>.jpg`（临时文件 + 原子 rename）；命中直接读缓存；容量上限 64MB，超出按 mtime 淘汰；删除整段录像时清理该 `recordingId` 的缓存目录。
- 解码/缩放/编码/写盘全部在录制锁之外完成，不会拖慢 `recording.frameAt`；只读挂载的数据集 bundle 也能生成缩略图。
- 缓存写盘失败只降级为每次重新生成，不影响返回。

### `annotationProject.save` / `annotationProject.open`

独立的**标注项目文件夹**，不是工作流的 `project.get` / `project.set`，不改变当前工作流、不发 `project.changed`。普通录屏仍在设备会话临时目录中，断开/关闭会话会删除；只有显式保存的文件夹能跨引擎重启恢复。两个方法都需要已有的 `deviceId: string` 会话；不会连接设备或重启引擎。

```ts
// JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue }
// project 顶层必须是对象；其内部内容由前端定义，引擎不解释或改写。
type AnnotationProjectSaveParams = {
  deviceId: string;
  path: string; // 用户选定的绝对文件夹路径，不是 manifest 文件路径
  recordingIds: string[]; // 本会话内的已停止录屏；可为空，重复 ID 去重
  project: { [key: string]: JSONValue };
};
type AnnotationProjectSaveResult = { path: string }; // 规范化后的绝对目录路径
type AnnotationProjectOpenParams = { deviceId: string; path: string };
type AnnotationProjectOpenResult = {
  project: { [key: string]: JSONValue };
  recordingIds: { [originalId: string]: string }; // 保存时 ID → 本次新导入的 ID
};
```

- **保存**：`annotationProject.save` 在录屏锁内用 SQLite backup 复制完整快照（不是直接复制可能带 journal/WAL 的数据库）。参数中含正在录制的 ID、未知/非法 ID、关闭的会话均报错；别的未包含的录屏仍在录制不影响保存。元数据采用 UTF-8 紧凑 JSON 序列化，最大 **256 MiB**，拒绝 NaN/Infinity 和非 JSON 值；图片等由前端去重后放入 `project`，引擎不另做图片去重或资源寻址。
- **文件格式 v1**：目录根的 `manifest.json` 为 `{ "version": 1, "project": {...}, "recordings": { "原32位小写UUID": "recording-随机UUID.sqlite3" } }`，所有被引用的 SQLite 都在同一目录内，目录可整体移动/备份，不依赖原设备或临时目录。
- **安全重复保存**：父目录须已存在；接受新目录、已有空目录，或含有效 v1 manifest（包含合法映射及现存文件）的项目目录。拒绝文件路径、符号链接目标、相对路径、当前会话录屏临时目录及其子目录、非空的无关目录或无效 manifest，不递归替换/删除用户目录。新目录先在同级临时目录完成全部快照与 manifest，再原子 rename 发布；已有项目先发布新的唯一命名快照，最后原子替换 manifest。失败时旧 manifest 保持不变，不会指向半写入快照。已有无关文件保留；旧版本快照也保留，避免并发打开旧 manifest 时丢文件（重复保存会增加磁盘占用，无自动垃圾回收）。进程内 save/open 串行；不提供跨引擎进程的协作写锁。
- **打开**：`annotationProject.open` 校验 manifest/version/映射、文件名、重复键、文件存在性与目录边界，拒绝绝对路径、路径穿越、符号链接录屏以及大小超过 **68 MiB** 的 manifest；SQLite 要通过完整性及 `frames(idx INTEGER PRIMARY KEY, jpeg BLOB NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, ts REAL NOT NULL)` schema/行类型检查。先完整复制并验证全部录屏，再一次导入会话的临时存储；失败不留下部分可见录屏。
- 每次打开都会生成**全新录屏 ID**；导入的录屏可正常使用 `recording.meta` / `recording.frameAt` / `recording.dropFrames` / `recording.delete`，这些编辑不修改保存的 SQLite。`project` 原样返回，**不会递归替换元数据内的录屏 ID**；前端必须用返回的 `recordingIds` 映射更新自己定义的引用。相同文件夹可反复打开，互不共享可变录屏。导入后仍需再次 save 才能持久化本次编辑。


### `recognizer.preview`

`{ deviceId, previewId?, examples: [{ rect, label }], conf?, iou?, imgsz?, tile?, tileSize?, tileOverlap? }`
→ `{ dets: [{ class, conf, bbox }], ms, inferMs, queueMs, device, width, height }`

- 弹窗「实时检测」用：用**当前画面**当参考帧，按示例算向量后跑一次检测（像素坐标框）；
- `previewId` 用来复用参考图（同一会话只算一次视觉向量），换会话时清掉旧参考图；
- `examples[].image`（可选，data URL）是每个示例自己的冻结帧：只在示例/参数变化时带一次，
  引擎按 index 落盘复用作参考图；
- `freeze`（默认 true）只冻结**检测目标帧**；实时检测请传 `false` 用当前帧；
- `tile` / `tileSize` / `tileOverlap` 打开分块检测；`bbox` 是当前画面的像素坐标；
- 同步返回；`ms` = 引擎侧总耗时，`inferMs` = 真正推理耗时，`queueMs` = 等 worker 锁
  的时间（运行时识别器也在跑时会变长）；`device` = worker 实际推理设备（`cuda` / `cpu`），
  界面用它标出 GPU/CPU —— CPU 版组件会明显慢。
- 带示例的预览（YOLOE 视觉提示）期间（最后一次调用后 3s 内）**运行时 yolo 识别暂停提交**，
  直接复用上一次结果：两者共用一个 worker，不同词表/示例来回切换会把时间全花在重建类向量上，
  预览还会被运行时推理饿到十几秒。弹窗关掉 3s 后自动恢复；这段时间识别器可能按 `max_age_frames`
  返回"没命中"，属于预期行为。**固定类别模型的预览不带示例、不改 worker 配置，不会暂停运行时
  识别**（否则投屏会在整段预览期间显示未命中，看起来像识别框闪没了）。

### `recognizer.live`

`{ deviceId, label }`
→ `{ label, exists, enabled, state, score, reason, frameIndex, resultFrame, lagFrames, frameAgeMs, vote, spec }`

- 只读运行时判定快照，**不触发推理**：`state` 是投票后的 `confirmed / pending / idle`
  （稳定 / 待确认 / 未命中），`score` 是这条判定的分数；
- `reason` 解释这一帧为什么命中/没命中：`hit` / `no_hit` / `stale`（结果过期）/
  `preview_hold`（预览或试跑让路中）/ `unavailable`（组件未就绪）/ `no_image`（没有画面）/
  `disabled`（识别器已关闭）/ `not_loaded`（当前执行图里没有它）/ `skip`（刚启用等下一帧）/
  `idle`（还没跑过）；
- `resultFrame` 是最近一次 YOLO 结果对应的源帧号（`-1` = 还没有），`lagFrames` 是它与
  当前判定帧的差（`-1` = 未知），`frameAgeMs` 是判定帧本身的年龄；
- `spec` 是**已保存**的参数摘要（`threshold / imgsz / tile / tileSize / classes / roi / search`），
  识别器不存在时为 `null`。运行时以它为准，不是弹窗里未保存的滑块值；
- 这是"预览命中、投屏未命中"的排查入口：让路、过期、投票、类别/ROI 对不上都能区分开。

### `recognizer.probe`

`{ deviceId, label }`
→ `{ label, dets: [{ class, conf, bbox }], ms, inferMs, queueMs, device, width, height, frameIndex, frameAgeMs, pausedRuntimeMs, spec }`

- 用**已保存**的识别器参数（`threshold / imgsz / tile / classes / roi`，IoU 固定 `0.45`）
  在**当前帧**同步跑一次，`bbox` 是像素坐标；多类别目标原样保留（不做运行时按识别器标签的合并）；
- 与运行时同参数，但仍不投票、不判过期，所以它回答"按保存参数这一帧能不能检出"，
  而不是"运行时这一帧为什么没判定成功"（后者看 `recognizer.live`）；
- 走预览通道，会让运行时识别暂停约 `3` 秒（`pausedRuntimeMs`），界面必须提示；
- 没有保存的识别器 / 不是 `type: "yolo"` / 没有画面时报错。

### `recognizer.rename`

`{ deviceId, label, to }` → `{ from, to, refs: { nodes, edges, scores }, graph }`

- 给识别器改名，**所有引用一起改**：节点 `enter` / 边 `when`·`condition`（all_of / any_of /
  none_of）/ 动作 `target`·`to_target` / 动作里 `$score` 引用到的标签。
  少改一处，`validate()` 就会在保存时报"引用了未定义的识别器"
- `refs` 是改动处数，界面用来说明"顺带更新了几处引用"
- **模板文件不跟着改名**：spec 里存的是相对路径（`templates/x.png`），文件叫什么对匹配没影响
- 名字校验（`core/graph.py: validate_recognizer_label`）：非空、≤48 字符、不能带 `/` `\`
  或控制字符、不能用保留名 `always`（"无条件边"的哨兵值）、不能和现有识别器重名
- 前端在输入框里做了同一套规则的即时校验（`features/recognizers/recognizer-name.ts`），
  但**引擎才是权威**：它拦下来（重名、写盘失败）的原因照样会出现在错误条与事件栏

### `recognizer.remove`

`{ deviceId, label }` → `{ removed, graph }`；被节点/边引用时**拒绝删除**并列出被谁用了
（改名不需要这道限制：引用会跟着改）。

- 删的不只是 spec：`templates/<label>.png` 也会一起清掉。颜色识别器（纯色区域降级来的）
  spec 里没有 `template` 字段，但录制时同样写了那个文件 —— 只按 spec 删会留下它，
  用户会以为"没删干净"

### `run.start` / `run.stop`

`{ deviceId }` → `{ ok: true, running: boolean }`。
`run.start` 要求状态图里至少有一个节点，否则报「状态图还没有节点：先在画面上框选录制一个界面」。

### `run.status`（恢复运行态）

`{ deviceId }` → `{ deviceId, workflowRoot, running, runningWorkflowRoots: string[], runRevision }`。

- 返回设备上实际仍在运行、等待子流程或执行中的工作流目录；不把 idle/已结束的 runner 当成运行。
- 只取短会话锁，不等待执行/生命周期锁。界面重载、新窗口接管已有设备时读取此快照，不能只恢复画面而遗漏停止入口。
- `engine.frame` 同样携带 `workflowRoot`、`running`、`runningWorkflowRoots`、`runRevision`，用于漏通知后的持续对账。旧引擎没有这些可选字段时，不据此清空运行态。
- `run.started` / `run.stopped` 也携带设备会话内单调递增的 `runRevision`。前端忽略较小 revision 的运行状态，防异步旧帧覆盖新的停止/启动；设备断开后重置 revision。高亮节点本身不是运行状态的证据。
- 没有运行态时画布头部仍保留独立停止入口，向引擎发送当前工作流的停止请求；不得因画布空、扫描状态滞后或运行通知漏失而禁用停止。

### `run.resume` / `run.step` / `run.breakpoint`（调试）

- `run.resume { deviceId }` → `{ ok, paused }`：断点暂停后**继续跑到下一个断点或链尾**。
- `run.step { deviceId }` → `{ ok, paused }`：**单步** —— 放行当前这一步，执行完、进入下一步之前
  再暂停（暂停时同样发 `breakpoint_hit`，`message` 以「单步：」开头）。引擎用"进入步骤计数器"
  判断是不是"新的一步"，所以循环体回到同一节也会停。
- `run.breakpoint { deviceId, edgeId, enabled }` → `{ edgeId, enabled, breakpoints: string[] }`：
  设/清断点。参数名历史原因叫 `edgeId`，**语义是步骤 id**（`flow.steps[].id`），不要按边的思路理解。
- 断点在**执行前**停（`paused_at = step id`），引擎不再 tick 后续步骤；`run.resume` / `run.step`
  都会发 `run.resumed`。断点集合在 `run.start` **不清空**（重新运行仍保留），只清"已命中"记录。

### Android 多屏（`Android:///?serial=<serial>&display=<逻辑屏号>&physical=<物理屏id>`）

模拟器（MuMu 这类）会把「在模拟器里点开的应用」放到**另一块 Android 虚拟屏**上 —— 就是它窗口
顶上那些标签页。这不是多开实例，而是**同一台设备（同一个 adb serial）上的多块屏**。

- 扫描只发现主屏和**已有应用的附屏**：MuMu 会预留空的 display 槽位，
  `SurfaceFlinger` 报出的屏幕数不等于当前打开的标签页数；空槽没有 Activity、没有可用画面，不能作为设备。
  **设备选择器一台模拟器只显示主屏**，点它只连主屏。
  画面上方「添加屏幕」展开时自动刷新，列出未连接且已打开应用的附屏；
  切回本 App 也会自动刷新。点选后才启动该屏的 scrcpy/ADB 会话；
  已连接屏显示为可切换标签，附屏旁的 × 只断开本 App 的该屏连接，不关闭模拟器应用。
- 附屏 `id=android:<serial>:<物理屏id>`、
  `uri=Android:///?serial=<serial>&display=<逻辑屏号>&physical=<物理屏id>`；名字形如
  `MuMu 12 · 屏4 · com.netease.onmyoji.wyzymnqsd_cps`。屏号重排后 URI/名称更新，会话 id 不变。
- 屏号是**逻辑 display id**（`dumpsys display` 的 `displayId`，也是 scrcpy 的 `--display-id`）；
  抓图时内部换算成 scrcpy `display_id` 要的**物理 id**（两者不是一回事），所以 URI 里直接写物理 id 也认
- 同一台设备的不同屏是**独立会话**：各 scrcpy server 有独立十六进制 `scid`、
  `scrcpy_<scid>` socket 和临时 jar 路径；`display_id=<逻辑屏号>` 指定视频与触控目标。
- 主屏也会在内部查物理 id 并明确指定 `display_id=0`；
  不指定 `-d` 时 MuMu 多屏可能选到空附屏。scrcpy 首帧未到或断流时，
  回退**同一块物理屏**的 ADB 截图，不得拿主屏冒充附屏；`linkNote` 写明通道。
- 首帧等待默认 5s（`GAMEPILOT_SCRCPY_FIRST_FRAME_TIMEOUT` 秒可调），握手完到第一张
  解码帧才算连上；超时报错里注明等待时长与视频流状态。
- 引擎启动后**第一次**连某台设备时，会先清掉上一轮异常退出残留的 scrcpy server 和
  它留下的 `adb forward`：残留 server 会一直占着编码器，让新 server 的首帧从 ~0.2s
  退化到数秒，表现成反复「视频首帧未到」。清理由同一引擎进程对同一 serial 只做一次，
  所以本 App 多屏并行不会互相误杀；**同一台设备同一时间只应由一个引擎接管**
  （另开一个 App 窗口连接时，会清掉前一个窗口正在用的 server，前一个窗口重连即可）。
- 已连接的附屏扫描缺席时在同一次刷新里复核一次；两次均不存在才释放旧会话，
  不让空槽的旧连接继续显示黑屏；
  ADB 降级输入每次按物理 id 核对当前逻辑屏号，再发送 `input -d <当前逻辑屏号>`。
- 屏没了（标签页关掉、预留槽位没有应用或屏号重排）再连会明确报错，**不会静默退回主屏**。
- 枚举先用 `dumpsys SurfaceFlinger --display-id` 定位物理屏，再用 `dumpsys display`
  对应逻辑屏号、`dumpsys activity activities` 判断 MuMu 附屏是否真有应用；
  scrcpy 自己建的虚拟屏与 MuMu 空槽不会混进列表。

### 本机窗口列表（`window.list`）

界面上的「本机窗口」选择器用它列出**可以绑定**的窗口（统一入口，跨平台）：

- params：`{ "includeOwn": false }`（默认不列 GamePilot 自己的窗口）
- result：

```json
{
  "platform": "win32",
  "allowed": true,
  "note": "7 个可选窗口",
  "windows": [
    {
      "handle": 6698742,
      "hwnd": 6698742,
      "pid": 12345,
      "process": "Game.exe",
      "app": "Game.exe",
      "title": "某游戏 - 窗口",
      "class": "UnityWndClass",
      "label": "Game.exe — 某游戏 - 窗口",
      "x": 100, "y": 80, "width": 1280, "height": 720,
      "clientWidth": 1280, "clientHeight": 700,
      "minimized": false,
      "uri": "Windows:///?hwnd=6698742",
      "deviceId": "windows:6698742"
    }
  ]
}
```

- `platform`：`win32` / `darwin` / 其它。`allowed=false` 时 `windows` 为空，
  `note` 说明原因（macOS 缺「屏幕录制」权限时仍列出窗口，但标明抓到的是空白）
- 每一项都带 `uri` 与 `deviceId`：界面点一行就直接 `device.connect { uri }`；
  手输句柄时按平台拼 `Windows:///?hwnd=<十进制>` / `Mac:///?window=<句柄>`
- Windows 的 `handle`/`hwnd` 是 `EnumWindows` 给的 `HWND`；macOS 的 `handle` 是 `kCGWindowNumber`
- **窗口句柄会随窗口重开而变**，跨重启不要缓存 URI；窗口关闭后重连会报
  「没找到目标窗口」，重新挑一个即可

### 在屏幕上选窗口（`window.pick`，仅 Windows）

不用在列表里翻找：调用后阻塞等用户在屏幕上点一下目标窗口，返回和 `window.list`
同一结构的窗口信息（`handle` / `uri` / `deviceId` / 进程 / 标题 / 尺寸）。

- params：`{ "timeoutMs": 15000 }`（最长 60s，默认 15s）
- result：

```json
{
  "platform": "win32",
  "allowed": true,
  "note": "已选取窗口",
  "window": { "handle": 6698742, "deviceId": "windows:6698742", "uri": "Windows:///?hwnd=6698742", "process": "Game.exe", "title": "某游戏 - 窗口", "width": 1280, "height": 720 }
}
```

- 超时/点到 GamePilot 自己 → `window: null`，`note` 说明原因；
- 实现：轮询全局左键（`GetAsyncKeyState`，不需要装钩子/管理员）→ `WindowFromPoint`
  → 顶层窗口 → 同 `window.list` 的窗口信息；点自己的窗口会跳过继续等；
- 只支持 Windows；其它平台返回 `allowed=false`。

### Windows 本机窗口（`Windows:///?hwnd=<句柄>`）

把 PC 上的一个窗口当设备：只抓这个窗口的画面，点/拖/按键/打字都发给它。

- `?hwnd=<十进制>`：窗口句柄（`window.list` 里的 `hwnd`）。
  也支持 `?pid=<pid>` / `?title=<标题包含>` / `?exe=<进程名>` 作为兜底定位
- 另外支持 `?class=<窗口类名>`（例如 `UnityWndClass`、`UnrealWindow`）
- 抓图（URI 参数 `capture=`）：
  - `capture=auto`（默认）：优先用 Windows 默认依赖 `windows-capture` 的 **WGC（Windows Graphics Capture，
    微软官方 API，Win10 1903+）**，通道不可用时回退下一条离线链路
  - WGC 通道：按窗口抓、支持 D3D/GPU 渲染、被其它窗口遮挡也能拿到内容；实测同一款 UE 窗口
    ~50fps、单帧拷贝 <5ms（对比 `PrintWindow` 23ms/帧）。帧是整窗 BGRA，引擎按客户区偏移裁成 BGR
  - 回退链路：`PrintWindow(PW_RENDERFULLCONTENT | PW_CLIENTONLY)` → 整窗裁剪 → `BitBlt` 屏幕 DC
    （**要求窗口可见、未被遮挡**）→ 窗口 DC；全黑帧自动跳过，全失败报错并给排查建议
  - `capture=wgc|printwindow|screen` 可强制指定。最小化不主动关闭 WGC；没有实际新帧时才暂停画面。
- 输入通道由每个窗口连接决定，手动和 AI 共用。AI 的 `agent:<UUID>` 标识控制权，不覆盖通道。
  - `post=global`（**界面「前台」**）：`SendInput` 系统级输入，会激活目标窗口并移动鼠标
    （默认 `activate=true`、`restore_cursor=true` 尽力把指针放回原处）
  - `post=sync`（**界面默认「后台」**）：`SendMessageTimeoutW` 把鼠标/键盘消息**直接送进窗口过程**（不经过消息队列），
    **不抢鼠标、不抢焦点**。实测 UE/Unity 这类"只处理送进来的消息"的游戏，后台点击/按键走这条通；
    目标 200ms 不响应会报错（防止把引擎拖死）
  - `post=sync&strategy=uia`（**界面「桌面应用」**）：点击和文字优先走 UI Automation，未命中回退同步消息；安全字段拒绝不回退。
  - `post=message`（URI 未指定通道时的默认值）：`PostMessage` 排队投递，不阻塞；部分游戏/引擎会忽略（实测同一款 UE 游戏
    后台收不到 WM_MOUSEMOVE/点击），作高级兼容档保留
  - `post=hybrid`：兼容档——动作前临时把目标窗口切前台、用真实 `SendInput`，
    动作后把焦点还原给原来的窗口（会闪一下）。游戏只认真实输入时的最后手段
  - `cursor=1`：给 `sync`/`message` 叠加"光标跟随"——手势期间临时把系统指针放到目标点、抬手放回；
    兼容那些用系统光标位置（而不是消息 lParam）算落点的 UI。**不激活窗口、不抢焦点**
- 后台消息会沿子窗口树投给**真正接收输入的子窗口**（Chromium/Electron 的
  `Chrome_RenderWidgetHostHWND`、WinForms/Tk 的控件窗口），不是一律投给顶层窗口
- `allowed` 恒为 true（Windows 没有屏幕录制授权概念）
- `channel` 返回 `win32`；`linkNote` 带进程名、标题、尺寸、输入方式与抓图通道（`抓图=wgc` 等）
- 常见限制：独占全屏（exclusive fullscreen）窗口 WGC/PrintWindow 都抓不到，需要游戏改窗口化/无边框；
  以管理员身份运行的游戏要求 GamePilot 也以管理员运行（UIPI 会拦下普通权限的输入）；
  带反作弊/驱动级原始输入的游戏，用户态消息注入仍可能无效 —— 这种只能前台 `SendInput`

### macOS 本机窗口（`Mac:///?window=<句柄>`）

- `mac.windows` → `{platform, allowed, windows:[{handle,pid,app,title,label,x,y,width,height,uri}]}`
  - `allowed=false` 表示缺「屏幕录制」权限，抓到的是空白
  - `handle` 就是 `kCGWindowNumber`，可以直接拼 URI：`Mac:///?window=89`
- 也支持 `Mac:///?pid=<pid>` 和 `Mac:///?app=<App 名>`（取该 App 最前面的窗口）
- `channel` 返回 `quartz`；`linkNote` 里带窗口标题与位置尺寸
- 新版界面统一走 `window.list`（返回同样的窗口表 + `deviceId`）；`mac.windows` 保留作兼容别名

### iOS 设备（`iOS:///?udid=xxx`）

URI 里用 `udid`（`pymobiledevice3 usbmux list` 的 `Identifier`）。

- **仅 iOS ≥ 17.4**：低版本没有可用的用户态 RSD 隧道，连接时会直接报错说明
- `channel` 返回 `dvt`（RSD 隧道 + DVT 截图，约 ~8fps / 2796×1290）；
  `linkNote` 里带分辨率与当前 USB 配置（`usb` 字段单独给一份测绘结果）
- 不需要切 USB 配置、不需要 sudo；切到配置 2 反而会让 usbmux 消失
- 控制走 pymobiledevice3 CoreDevice HID：`device.touch/tap/swipe/key/text` 全部可用；
  `back`/`recents` 映射到 Home（iOS 没有这两个键）
- 依赖：`pymobiledevice3`（默认 `uv sync` 已安装；DVT 采集 + HID）
- HID 服务由设备上的 **DeveloperDiskImage** 提供（`dtuhidd`）：没挂 DDI 时只在申请 HID 那一步报错，
  挂上即可 —— `pymobiledevice3 mounter auto-mount`（Windows 上也要这一步，macOS 平时由 Xcode 代劳）
- **一个引擎进程同时只带一台 iOS 设备**（用户态隧道是进程级单例）：连第二台会明确提示
  「先断开「某台」再连这台」，不会走到隧道那一步；多台要拆进程（见 `devices/ios.py`）

### `record.action`（把手动操作录成脚本里的一步）

`{ deviceId, action: {type, ...}, to? }` → `{ edgeId, graph }`。

画面栏开着「录操作」时，每次点击/滑动都会调它，一步 = 一条边：

- 这一步属于哪个界面？先按当前帧的识别结果判断（`Engine.locate()`，**不需要跑状态机**），
  判断不出来就用最近录过的节点
- 条件默认是"源界面的进入识别器"（在那个界面才做）；没有任何界面时退化成
  `{"always": true}`（无条件，进节点就做）
- `cooldown_ms` 默认 600：一次访问只做一次，不会 14fps 连点
- 录下来的边会记住 id；**下一次录新界面（`record.template` 建节点）时自动把 `to` 接上**，
  于是"录一个界面 → 点一下 → 再录一个界面"就得到 A --动作--> B 的完整流程
- 每次录制都会发一条 `engine.event`（type = `action_recorded`）

### `graph.node.add` / `graph.node.update` / `graph.node.remove` / `graph.edge.add`（legacy 状态图）

> **已废弃（步骤链工作流）**：当工作流内容 `graph.json` 里 **`flow.steps` 非空** 时，这四个 RPC 会返回
> `ValueError`（中文说明改用 `graph.save` / `record.action`）。桌面端中间栏已不再调用它们；
> 仅保留给**没有 flow** 的旧脚本与自动化测试。

这四个方法的 `deviceId` 也**可选**：不带 = 直接改**当前工作流**（清单 + 内容文件）并让所有会话热重载，
带 = 只改那台设备会话里的图（兼容旧路径）。

- `graph.node.add { name?, nodeId?, enter? }` → `{ nodeId, graph }`（不传 nodeId 时**分配一个没用过的 id**：
  `n_1`、`n_2`… 只增不减 —— 删过节点之后不能再用 `len(nodes)+1` 现算，那会撞上还活着的 id，
  把老界面顶掉，见 `session.next_node_id`。传了 nodeId 就是"往这个已有界面上加"）
- `graph.node.update { nodeId, patch: { name?, enter?, timeout_ms? } }` → `{ nodeId, graph }`
- `graph.node.remove { nodeId }` → `{ graph }`；**引用它的边会一起删掉**（否则图不合法）
- `graph.edge.add { from?, to?, when?, action? }` → `{ edgeId, graph }`；
  不传 `when` 时默认用源节点的第一个进入识别器（没有就退化成无条件边）

> **改了引擎方法要重启引擎**：引擎是壳在应用启动时拉起的独立进程，会一直活着；
> 代码更新后正在跑的那个仍是旧的，界面上会报 `-32601 未知方法`。
> 界面在 `engine.ready` / `engine.info` 里拿到方法表做能力校验（`apps/desktop/src/lib/engine-methods.ts`），
> 缺方法就把顶栏标成「引擎旧进程 · 重启」并给出一键重启 —— **新增前端会调用的方法时，把那行加进那张清单**。

### `project.get` / `project.set`（当前工作流）

一个工作流 = 一个目录：`workflow.json` 清单（type / defaults / recognizers / variables）+
按类型内容文件（流程 `graph.json`、行为树 `policy.json`、Jev `jev.json`）+ `templates/`。

- `project.get` → `{ root, graphPath, nodes, edges, recognizers, templates, type }`。
  `graphPath` = **清单文件路径** `<root>/workflow.json`（老布局在加载时自动迁移，迁移后同样）。
  `type` = 清单里的工作流类型（`flow` / `policy` / `jev`）：界面按它决定主编辑区打开哪个编辑器，
  **切工作区后即使工作区列表还没刷新也不会按流程兜底**；没有当前工作流时为空字符串。
  **「没有当前工作流」是一等状态**：没选过工作流时 `root` / `graphPath` / `type` 为空字符串
  （不伪造路径、不偷偷建目录），界面据此显示欢迎卡片。
- `project.set { dir }` → 切到该目录（不存在就创建），**热重载所有已连接设备的状态图**
  （保留各自当前节点与运行态），并广播 `project.changed`。
  `create: true` 只保证目录 / `templates/` 存在，**不会偷偷建工作流清单**；
  第一次 `graph.save` 才写出 `workflow.json`。

### 工作区 › 工作流（目录）

层级：**工作区（用户选的文件夹，可以有多个；工作区就是项目）› 工作流（= 一个目录）**。

| 方法 | 参数 | 返回 |
|---|---|---|
| `workspace.list` | `{}` | `{ active, recommended, items: [{ name, root, active, exists }] }` |
| `workspace.add` | `{ dir, name?, create? }` | `{ root, name, tree, current, items }` |
| `workspace.remove` | `{ dir, deleteFiles? }` | `{ active, items, tree, current, removed }` |
| `workspace.tree` | `{ root? }` | `{ root, workflows: [{ name, root, nodes, edges, recognizers, templates, modified, trigger, type }] }`（带 `root` = 只读那个工作区，不改当前） |
| `workflow.create` | `{ name, type? }` | `{ created, current, items }`（**name 必填**，界面会先弹输入框让你起名） |
| `workflow.duplicate` | `{ dir, name? }` | `{ created, current, items }` |
| `workflow.rename` | `{ dir, name }` | `{ root, current, items }` |
| `workflow.delete` | `{ dir }` | `{ removed, current, items }` |
| `workflow.export` | `{ dir, target }` | `{ target, files, bytes }`（整个工作流目录打成 zip；`target` 不是 `.zip` 结尾就补上） |
| `workflow.import` | `{ path, name? }` | `{ created, current, items }`（从 zip 还原成新工作流并切过去） |

要点：

- **工作区 = 用户自己选的文件夹**（任意绝对路径），记在 `<配置目录>/config.json` 的
  `{ active, workspaces, names }` 里，按最近使用排序；`names` 是"显示名"（界面上输的名字，
  可以是 `我的工作区` 而目录仍叫 `game-a`）；`GAMEPILOT_CONFIG_DIR` 换配置目录，
  `GAMEPILOT_WORKSPACE_DIR` 直接覆盖当前工作区（测试逃生口，跳过配置文件）。
- **接入一个空文件夹时什么都不建**：没有默认工作流、没有默认目录，等用户点「＋」（新建会话）。
- 工作流 = 工作区根下**含 `workflow.json` 清单的直接子目录**；兼容期只含老 `graph.json`
  的目录也算（加载时自动迁移）。隐藏目录（`.` 开头，老版本留下的 `.trash` 也在这类里）不算。
- 工作流目录布局：`workflow.json`（清单：version 2 / type / defaults / recognizers / variables）；
  流程另有 `graph.json`（flow / nodes / edges）；行为树 / Jev 工作流**没有** `graph.json`，
  内容在 `policy.json` / `jev.json`；`templates/` 所有类型共用。
- 工作流摘要：`{ name, root, nodes, edges, recognizers, templates, modified, trigger, type }`；
  `modified` 取清单 / 内容文件 / 目录 mtime 的最大值（epoch 秒），界面用来显示「10 分钟」这种相对时间。
- **`workflow.create` 的 `type`**（可选）：`policy`（行为树）/ `jev`（Jev 自动）/
  `flow`（流程，默认）；类型落盘在 **`workflow.json` 清单的 `type`**（不再写
  `graph.json.defaults.workflow_type`）。`flow` 会写清单 + `graph.json`；
  `policy` / `jev` 会写清单 + 一份**类型占位内容文件**（`policy.json` / `jev.json`，内容 `{}`，
  读取时按"空"处理），目录里一眼能看出类型；真实内容由编辑器第一次保存覆盖。
  摘要里的 `type` 以清单为准；
  老数据没有清单时按**内容**推断：有真实 `flow.steps`（或老 `nodes` / `edges`）→ `flow`；
  否则有 `policy.json` → `policy`，否则有 `jev.json` → `jev`，否则 `flow`。
- **老布局迁移**：只有 `graph.json` 的工作流在加载时拆成 `workflow.json`（type / defaults /
  recognizers / variables）+ 必要时保留 `graph.json`（有真实 `flow.steps` / 老 `nodes` / `edges`
  才保留；上一版自动塞的「定时触发」不算用户内容）。老 `defaults.workflow_type` 移进清单 `type`。
  行为树 / Jev 的老目录若确实有真实流程或节点/边，`graph.json` 原地保留以不丢数据。
- **删除一律是真删除**（`shutil.rmtree`，没有回收站）：`workflow.delete` 删工作流目录，
  `workspace.remove { deleteFiles: true }` 连整个工作区目录一起删。返回里的 `removed` 是被删掉的路径。
  `deleteFiles: false` 只从工作区列表移除，磁盘一个字节不动。
  风险由**界面二次确认**兜（确认文案必须写明"删除后不可恢复"）。
- 删的是当前工作流就自动切到剩下的第一个；一个都不剩就保持"没有当前工作流"。
- **导出 / 导入是"整个工作流目录"级别的备份，不是图 JSON**：`workflow.export { dir, target }`
  把目录打成 zip —— zip 里顶层目录 = 工作流目录名（`斗技/workflow.json`、`斗技/templates/…`），
  `workflow.json` / 按类型内容文件 / `templates/` / `annotations.json` / `annotations/` 都在里面；
  **跳过** `.runs/`（每次运行的执行证据：大，而且可能正被运行中的进程占用）、`__pycache__/`、
  `*.tmp`；符号链接不跟随（直接跳过，不把目录外的文件打进包）。**空的外来类型文档也不打包**：
  流程工作流里遗留的默认 `jev.json`（goal / actions / recognizers 都空）或空 `policy.json`（`{}`）
  不是用户数据，不进备份；非空的外来文档（历史实验 / 多文档工作流）照常保留，读不出来的坏文件也保留。
  `target` 是保存对话框选好的
  **绝对路径**（不是 `.zip` 结尾就补上、父目录不存在就建），先写临时文件再原子替换；
  返回 `{target, files, bytes}`（实际路径 / 打包文件数 / zip 字节数）。
- **`workflow.import { path, name? }` 导入成当前工作区里的一个新工作流并切过去**：`path` 是
  选文件对话框拿到的 zip；包根上或**唯一顶层目录**里有 `workflow.json`（老布局 `graph.json`
  也算）才认，否则报「压缩包里没有工作流」。`name` 省略时用 zip 文件名（去 `.zip`），
  文件名非法就退化成「导入的工作流」；重名自动「<名字>-导入」「<名字>-导入2」……，**绝不覆盖**
  已有工作流。安全上**解压前整包校验**：绝对路径 / 盘符 / 任何 `..` / `\` 分隔 / 符号链接条目
  一律拒绝；失败会清掉解压到一半的目录。老布局只有 `graph.json` 的包也可以（加载时迁移）。

界面侧规矩（浮层面板、⌘O、原生选目录 + 手输兜底、添加工作区要输名字、行内二次确认、
禁止 `window.prompt`）见 **[docs/WORKSPACE-CONTRACT.md](./WORKSPACE-CONTRACT.md)** —— 那份是完整事实来源。

### `template.image`

`{ label, grayscale? }` → `{ label, mode, width, height, png }`（base64 PNG）。

界面用它显示"我录的模板长什么样"；`grayscale=true` 返回黑白版 ——
模板匹配本身就是按灰度算的（引擎 `TemplateRecognizer` 用 `IMREAD_GRAYSCALE`），
所以黑白版就是它在算法里真正的样子。

### 判断条件（边的 `condition`）

```json
{ "all_of": ["a"], "any_of": ["b", "c"], "none_of": ["popup"],
  "min_score": 0.85, "within_ms": 5000 }
```

- `all_of` 全命中 / `any_of` 任一命中 / `none_of` 都不得出现（没写 `condition` 时等价于 `all_of=[when]`）
- `min_score`：分数门槛
- `within_ms`：**限时等待** —— 进入源节点后最多等这么久；超时这条边不再走，
  并上报一条 `edge_timeout`（每条边每次进入节点只报一次）
- 已经执行过的边不会在超时后又报一次（真机跑脚本时踩到过，已修）

### 步骤链并行与 Android 多指触控

步骤链增加 `parallel` / `parallelbranch` / `parallelend`。画布仍保存显式 `_out` 连线，并把各分支线性化为独立的结构区间；**普通模块多接线不等于并行**。

```json
[
  { "id": "start", "type": "manual" },
  { "id": "p", "type": "parallel", "params": { "mode": "all", "branches": 2 } },
  { "id": "b1", "type": "parallelbranch", "params": { "parallel": "p", "branch": 1 } },
  { "id": "move", "type": "swipe", "params": { "x": 0.2, "y": 0.8, "to_x": 0.2, "to_y": 0.6, "duration_ms": 150, "hold_ms": 2000, "finger": 1 } },
  { "id": "b2", "type": "parallelbranch", "params": { "parallel": "p", "branch": 2 } },
  { "id": "skill", "type": "click", "params": { "by": "coord", "x": 0.8, "y": 0.8, "finger": 2 } },
  { "id": "joined", "type": "parallelend", "params": { "parallel": "p" } }
]
```

- `branches` 为 2–4；分隔标记编号须完整且与所属并行头一致。标记由画布管理，不作为普通模块编辑。
- `mode: "all"`：所有分支完成后继续；任一失败即取消其余分支。
- `mode: "any"`：第一个成功完成的分支胜出并取消其余；单个失败不会提前结束其它分支，全部失败才失败。空分支会立即成功。
- 同一调度拍按分支顺序推进，运行变量共享；多分支写同一变量时后执行者覆盖，跨步骤的读改写不是原子事务。
- 分支内部可有等待、条件与循环；不允许从分支中间单独启动、调用子工作流或跳出该分支外的循环。分支内 `end` 仅结束本分支。
- 原有串行工作流不需要迁移。并行内触摸动作使用独立指针与时间调度，不以阻塞睡眠执行长按、滑动或末端保持。

`click` / `hold` / `swipe` 可指定 `finger: 1..10`；未指定时由运行分支自动分配。显式指定的手指被其它分支占用时会报错，不会抢走摇杆。设备连接结果的 `capabilities: { multiTouch, maxTouchPoints }` 表示当前控制通道能力；scrcpy 协议最多维护 10 个同时按下的触点，并非对真机触控硬件的实测。

新增持续触控步骤 `touch`：`params: { phase: "down" | "move" | "up", finger: 1..10, x?, y?, duration_ms? }`。坐标是归一化 0–1；按下、移动需要坐标，移动可设轨迹时长。`down` 保持按下并继续本分支，`up` 释放该分支拥有的触点。必须使用同一手指编号配对；分支/流程结束、停止、异常或被手动接管时自动释放。持久按下不能通过“单独执行动作”绕开流程生命周期。

使用并行或持续触控的流程在手动接管时暂停并释放触点，需要用户明确继续；旧串行单指流程保留原手动输入门控行为。暂停恢复可从头重新执行被取消的当前完整手势；如果持久 `down` 已完成且游标已走到后续步骤，恢复会明确提示从并行块头重新运行，不偷偷补按旧摇杆。每个控制消息仍串行发送，但多个指针的按下生命周期可以重叠。连接断开时只能尽力发送抬手，不能保证已经损坏的通道收到释放消息；不会改用 ADB 或其它屏幕偷偷重试。

帧通知增加可选 `activeStepIds` 数组，用于同时高亮各分支，旧 `node` 字段保留兼容。

### 工作流触控映射（不监听电脑键盘）


```json
{
    {"id": "move-pad", "name": "移动摇杆", "type": "joystick", "x": 0.18, "y": 0.8, "radius": 0.1},
    {"id": "skill-1", "name": "技能一", "type": "button", "x": 0.85, "y": 0.75}
  ]
}
```

- `id` 稳定且唯一，动作引用 `id` 而不是名称；改名或移动后引用不变。
- `x/y` 是图像内归一化坐标，`radius` 是相对于图像短边的圆半径（0.02–0.4），不是屏幕横纵方向各自百分比。摇杆用它计算推杆距离；按钮的可选半径只用于画面标记大小，实际触摸落在中心。
- 画面开启「映射」编辑后，右键在光标位置添加按钮或摇杆，再拖动定位及调整半径。保存退出编辑后，映射圆环和名称继续叠加显示；展示层不截获指针事件，不代替工作流发起动作。
- 摇杆外圈用于拖动整体位置；中心摇杆头可拖动进行圆形范围预览，松手/取消即回中。中心拖动不改变映射中心、不保存推杆方向，也不发送设备输入；工作流的实际方向及力度仍由映射动作参数配置。


```json
```

- 按键映射支持 `tap`（默认 50ms）、`hold`（默认 500ms）、持续 `down`、`up`。持续按下后需要后续抬起或流程结束释放；`down/up` 不使用持续时间。
- 摇杆支持 `move`、`up`。移动首次从中心按下再移到目标方向；八方向使用圆形像素距离，对角线不额外加速。`strength: 0..1` 表示推杆幅度。
- 摇杆 `duration_ms > 0` 表示到达方向后保持多久并自动抬起，`0` 表示持续保持并继续下一步，不是无限阻塞。分支结束仍自动释放，因此持续移动需要后接等待/循环。
- `finger` 可省略自动分配，支持与其它并行分支技能触点同时存在。同映射的持续按下、移动、抬起必须在同一执行分支中配对；停止、暂停、取消和断连沿用多指清理规则。独立 `action.run` 不允许执行映射动作，避免产生无人管理的持续触点。

### 基础操作（边的 `action`）

| type | 必填 | 说明 |
|---|---|---|
| `click` | `target` / `rect` / `x`+`y` | 轻触（`target` 用识别器中心，跟随识别结果） |
| `long_press` | 同 click，`duration_ms`（默认 800） | 长按（按下-等待-抬起） |
| `swipe` | 起点 + `to_x`/`to_y`，`duration_ms` | 滑动；可选 `path` / `hold_ms` 做连续滑动（见下） |
| `wait` | `seconds` | 等待（阻塞该设备循环） |
| `key` | `value` ∈ back/home/recents/power/volume_up/volume_down/enter/delete（手机系统键）；Windows 窗口另支持 `a-z` / `0-9` / `f1-f12` / `space` / `shift` / `ctrl` / `alt` / `tab` / `escape` / 方向键等游戏键 | 按键 |
| `text` | `value` | 输入文本 |

写错的脚本在 **`graph.save` 时就会报错**（指出是哪条边、缺什么参数），不会跑起来才在手机上点空。

`swipe` 的两个可选参数（ADR 0002，老脚本不写它们时行为完全不变）：

- `path`：`[[x, y], …]` 归一化折线（≥2 点）。给了就按这条折线逐点下发，`x/y/to_x/to_y` 缺省时
  取首尾；**只有偏离直线时才需要写**（录制会先做 RDP 简化，≤32 点）。
  典型用法是推摇杆：`path: [[0.2, 0.8], [0.2, 0.55]]` + `hold_ms: 2000`
- `hold_ms`：到终点后**按住不放**多少毫秒再抬手（`0` = 松手即结束，默认）。
  有实时触控通道（scrcpy / iOS HID / macOS CGEvent）时是真的按住；只有合成滑动通道
  （adb `input swipe`）时会被并进滑动时长，引擎会在日志里明确告警。

**约定**：`dst` 为空的边（"就做这个动作"）默认**一次访问只做一次**；
想重复做就显式写 `cooldown_ms`（例如 500 = 每 500ms 一次）。

### `device.touch`（实时触控，画面栏拖动就靠它）

`{ deviceId, phase: "down" | "move" | "up", x, y }` → `{ ok }`，坐标归一化（相对**画面**，不是容器）。

- **逐事件实时注入**：拖动过程中每个 move 单独发一个 32 字节 scrcpy 报文，
  不是松手后合成一次滑动 —— 合成滑动在手机上表现为"延迟一下跳过去"，不跟手
- 坐标必须落在真正画出画面的区域上（`object-contain` 的黑边不算），
  否则竖屏画面在横容器里点边缘会偏出一大截（前端 `lib/canvas.ts` 负责换算，有单测）
- 报文参数对齐参考实现 `panda-agent/.../touch_controller.py`：
  `pointer_id=1, pressure=1, action_button/buttons=PRIMARY`。
  「手指式」指针（`pointer_id=-1, buttons=0`）在桌面上拖动易回弹，系统不认
- `down` / `up` 各发一条 `engine.event`（`manual_input`）；`move` 不发事件（一次拖动上百个）

### `device.tap` / `device.swipe` / `device.key`（脚本/状态机用的合成操作）

画面栏直接操作设备时用这三个，走 scrcpy 控制通道（点击约 **0.1ms**，比
`adb shell input tap` 的 ~1030ms 快四个数量级）：

- `device.tap { deviceId, x, y }` → `{ ok }`（坐标是**归一化**的，与帧一致）
- `device.swipe { deviceId, x1, y1, x2, y2, durationMs }` → `{ ok }`
- `device.key { deviceId, key }` → `{ ok }`；
  key ∈ `back` / `home` / `recents` / `power` / `volume_up` / `volume_down` / `enter` / `delete`

每次操作都会发一条 `engine.event`（type = `manual_input`，消息如
`手动点击 (0.139, 0.922)（0.0ms）`），所以事件栏和时间轴能看到手动操作记录。

真机验证（OPPO A57）：控制通道 tap 到桌面「拨号」图标 → 画面差异 110.0（拨号盘打开）；
返回键 → 差异 112.7。

### `device.stream`

`{ deviceId, fps, maxWidth?, quality? }` → `{ ok, streamFps }`。界面告诉引擎"这台设备我只看 N fps"（**0 = 先别推帧**）。

- 引擎的截图、识别、状态机**照常跑**，只是不再编码 JPEG 推给界面
- 多设备同时投屏时这是最大的一笔开销：每帧 60~143KB，14fps 就是每台 1~2MB/s
- `maxWidth` / `quality` 可选，只覆盖推给界面的预览 JPEG（帧历史尺寸随实际编码结果）；0 = 不覆盖
- 界面的策略：单画面看的那台 30fps 全分辨率；多开每台 6~10fps，按设备总数分配总帧预算，预览最多 640 宽 / 质量 70；窗口不可见 0fps

#### 采集与执行调度

- 每设备独立采集推流、串行执行和录屏写入线程；慢识别、长按、证据落盘不占采集线程。
- 执行与录屏各只有一个最新帧槽位，忙时覆盖旧待处理帧，不积压后补。
  录屏索引允许跳号；停止录屏只保留已提交帧，不等待待处理帧，旧录屏任务不会写入新录屏。
- `engine.frame` 的 `index` / `ts` 属于当前视频帧，`detectionIndex` / `detectionTs` 属于最近完成的感知；
  某一拍判定为空（yolo 结果过期/预览让路/执行线程被动作挡住）时，显示层最多沿用上一次**非空**
  结果 1.2s 再清空，避免投屏识别框与素材区读数每帧闪烁；点击/条件仍按实时 `engine.detections`
  判断，显示保持不参与决策。Session 的 OCR/YOLO 缓存也按源图 500ms 时效判断，完成不能续期。
- `device.status` 提供 `executionMs`、`executionFrames`、`executionIndex`、`executionDropped`、
  `recordingDropped`，与视频 `fps` 分开统计；掉执行帧表示主动跳过旧截图，不表示投屏丢帧。
- 停止运行立即置取消信号，拒绝后续输入；支持实时触控的点击/长按/滑动会提前抬手。
  仅有同步合成输入的控制器不能硬抢占已发出的调用，但不会阻塞独立投屏。

### `timeline.get`

`{ deviceId, limit }` → `{ frames: [...], events: [...], evidence: {...} | null }`（最近 N 帧摘要 + 事件 + 最近一次运行的证据摘要，供时间轴回溯）。

### 点击定位方式协议

`flow.steps[].params.by` 只接受英文枚举：`recognizer`（识别器）、`coord`（坐标点）、
`region`（矩形内随机）。显式枚举决定定位方式，不根据其它残留字段重新猜测。
省略 `by` 时才按 `rec` / `rect` 推断；显式空值、未知值及旧中文枚举均报错，不提供迁移或兼容。
界面文案、日志与用户自定义的识别器名称仍可使用中文。

识别器点击在界面上拆成「图像识别」和「AI 识别」两项，但协议都是 `by: "recognizer"`：
细分只写在 `params.ai: true`（AI）或缺省（图像），引擎不读取该字段，旧图无需迁移。

### `run.evidence`

`{ deviceId, workflowRoot? }` → `{ evidence: {...} | null }`。**最近一次运行**的证据目录（没跑过 / `defaults.evidence = false` 时 `null`）：

```json
{
  "dir": ".runs/20261018-201233",
  "steps": [
    {
      "index": 1, "stepId": "s1", "kind": "click", "ts": 1760...,
      "screenshot": "001_step_s1.jpg",
      "message": "",
      "params": { "by": "coord", "x": 0.5, "y": 0.5 },
      "result": "点击 · 0.50, 0.50",
      "score": 0.91, "matchedRect": [0.1, 0.2, 0.3, 0.4],
      "durationMs": 42
    }
  ]
}
```

- 目录在**工作流根**下的 `.runs/<时间戳>/`，只保留最近 10 次（截图占地方）；
- `params` 是这一步的实际入参（变量已求值）；`score` / `matchedRect` 只有「按识别器定位」的动作才有；
- 失败的那一步另有 `tag=failed` 的截图，`message` 里是失败原因。
- 截图编码、磁盘写入和 trace 批量 flush 在独立后台线程；执行线程只提交记录。截图最多 8 项待写（同文件保留最新任务），过载的中间截图会省略并在 `droppedScreenshots` 计数；`screenshot` 仅成功写盘后填入。
- `steps` 最多保留最近 5000 条摘要，较旧摘要数在 `droppedStepRecords` 返回，完整事件流水仍写入 trace.jsonl；事件待写缓冲约 1MiB，持续磁盘阻塞时会产生有界背压。
- 收尾最多等待后台 1 秒，不让停止无限等盘；`writerPending` / `pendingScreenshots` 公开尚未完成的写入。进程被强制终止时未写完的证据不保证保存。

### `evidence.image`

`{ deviceId, name, workflowRoot? }` → `{ name, jpeg }`（base64）。只接受证据目录里的**单层文件名**（防目录穿越），取不到直接报错。

### `action.run`

`{ deviceId, action }` → `{ ok: true, described }`。界面上的「立即执行这一步」：**不进入流程**，
直接按 §4「基础操作」的 `action` 形状执行一次（没在跑的时候会先截一帧做识别）。

### `variable.set`

`{ deviceId, name, value }` → `{ name, value }`。改**运行期**变量（调试用，不写回工作流；
下一次 `run.start` 会按 `graph.variables` 重置）。

### OCR：`ocr.status` / `ocr.load` / `ocr.recognize` / `ocr.cancel`

| 方法 | 参数 | 立即返回 | 说明 |
|---|---|---|---|
| `ocr.status` | — | `{ modelId, modelName, sizeMb, state, downloaded, loaded, progress, downloadedBytes, totalBytes, stage, error }` | 模型状态。`state` 是 `not_downloaded` / `downloading` / `downloaded` / `ready` / `error` |
| `ocr.load` | — | 立刻返回，进度走 `ocr.progress` 通知 | 后台加载 PP-OCRv4；等 RPC 返回会超时，所以不等 |
| `ocr.recognize` | `{ deviceId, rect? }` | 立刻返回，结果走 `ocr.result` 通知 | 拿当前帧做一次整图（或选区）识别 |
| `ocr.cancel` | — | `{ cancelled: true }` | 杀掉 OCR 子进程（ONNX 不支持协作式中断），会补一条 `cancelled: true` 的结果 |

- 识别是**异步**的：`ocr.recognize` 只提交任务，文字与框在 `ocr.result` 通知里回来；
- 流程里的文字识别**不走**这四个方法，而是 `ocr` 类型的识别器（见 `record.ocr`）——它每次 tick 都能重试、有超时、能进证据。

### YOLO 组件：`yolo.status` / `yolo.install` / `yolo.remove`

| 方法 | 参数 | 立即返回 | 说明 |
|---|---|---|---|
| `yolo.status` | — | `{ component, runtime }` | `component` 是组件安装状态（版本/路径/大小/manifest）；`runtime` 是 worker 是否就绪、**推理设备 `device`（cuda/cpu）**、当前生效词表、错误，以及 `model` / `modelType`（`prompt` 提示模型或 `fixed` 固定类别模型，未登记为空串）/ `modelRegistered`（是否已有合法登记） |
| `yolo.install` | `{ source? }` | `{ accepted: true }`，进度走 `yolo.progress` 通知 | 从 http(s) / `file://` / 本地 zip 安装可选组件；省略 `source` 时读 `GAMEPILOT_YOLO_COMPONENT_URL` |
| `yolo.remove` | — | 卸载后的组件 status | 删掉当前版本（其它版本目录保留，便于回滚） |

- 组件是**可选下载**：独立 worker（内含 torch + 模型）装在用户数据目录，主安装包保持轻量；
- 组件分 **CPU / CUDA 两种变体**（`manifest.variant`）：有 NVIDIA 显卡装 CUDA 版（约 4~5GB，
  推理 ~15~20ms），否则 CPU 版（约 400MB，推理 ~60ms/次）；装错变体会在日志里出现
  `AI 组件在 CPU 上推理（variant=cpu）…` 的 warning，弹窗检测行也会标 `CPU`；
- 组件 worker 需上报模型类型/类别（`ready` 消息带 `modelType`/`classes`）：旧组件不上报时
  模型无法登记，界面显示「未登记」且检查动作报「请更换 AI 组件」——模型类型不再靠猜；
- 安装是**异步**的：`yolo.progress` 依次给出 `downloading` / `extracting` / `verifying` / `done` / `error`；
- 组件的 manifest 会校验名称、版本和 worker 文件，失败不会改动当前版本；
- `yolo` 类型识别器在组件/依赖不可用时返回"没命中"，不会拖垮状态机。

### 训练数据集：`model.dataset.preview` / `model.dataset.export`

扫描当前工作区（没选工作区时回退到当前工作流目录的父目录）所有 `workflow.json` 清单里 `yolo`
识别器的示例框：先把数据「体检」一遍，再导出标准 YOLO 数据集。

| 方法 | 参数 | 立即返回 | 说明 |
|---|---|---|---|
| `model.dataset.preview` | `{ requestId?, annotationSnapshot?, imageSources?, method? }` | `{ root, classes, totalImages, totalBoxes, workflows, samples, sources, orphanImages, warnings, blockers, hardBlockers, groups, ready }` | 只读体检（`imageSources` / `method` / `groups` / `hardBlockers` 见「定位 + 分类器」）。`classes[]` = `{ label, images, boxes, workflowCount, notes[] }`（`images` 是该类出现的**画面**数、`boxes` 是框数）；`workflows[]` = `{ name, path, yoloRecognizers, examples }`；`samples[]` = 训练集缩略图（每张画面一条，最多 12）；`sources[]` = 按工作流聚合的数据来源；`ready` = 无 blockers 且 `totalImages > 0` |
| `model.dataset.export` | `{ dir, valRatio? }` | `{ dir, classes, images, boxes, train, val, warnings }` | 导出到 `dir`（必须**不存在或为空目录**，否则报错）；`images` = 画面数、`boxes` = label 行总数；`classes[]` = `{ label, images, train, val }`（按画面统计） |

提供 `requestId` 时，体检期间推送 `model.dataset.preview.progress` 通知：
`{ requestId, phase, completed, total }`，`phase` = `scan`（逐份 `annotations.json`）`hash`（逐张标注图片）`complete`。
计数都是真实处理量：`scan` 为已读/校验文档数，`hash` 为已读取并去重的图片数（同内容只读一次），
`complete` 仅在成功返回前发一次，失败不发。`annotationSnapshot` 内存快照路径没有磁盘读取，只发
`scan 0/0` 与 `complete 0/0`，前端据此不显示百分比。无 `requestId` 的调用完全不推送通知。

- **按画面聚合（v2 关键修正）**：用源图内容 sha1 把标注框分组成「画面」，**同一画面（跨识别器、
  甚至存成多个文件名）只训练一张图**；一张图可以有多个框/多个类别，labels 里每个框写一行。
  `totalImages` = 不同画面数，`totalBoxes` = 标注框总数；同一画面多框时 `warnings` 会提示
  「同一画面有多个框：共 N 张图 / M 个框（按一张图多框处理）」；
- **类别以示例框的 `label` 为准（多类标注）**：有意义的非自动名（如 `enemy`/`hero`）**直接作为类别**，
  同一识别器/同一画面可以落多个类别（多类标注不报 warning，只在 `classes[].notes` 记中性说明）；
  空 `label` 或 `ai_<N>` 自动名（历史脏数据）才归一为识别器名（`spec.label`/key），并在
  `classes[].notes` / `warnings` 里提示；
- 每类画面数 < 20 会进 `blockers`（`ready=false`，多框不会把画面数刷上去），提示补样本；
  `ai_<N>` 形式的自动名也会 warning 建议改成有意义的类别名；
- 缺失图片、坏清单 / 内容文件、非法示例框只记 warning 不会中断；`orphanImages` 统计
  `templates/*_ai*.png` 里没有被任何示例引用的数量（仅提示，可清理；这些历史残留**不计入**训练集）；
- `samples[]`：`{ label, image, width, height, rect, source, boxes, boxList }`，最多 12 条（每张画面一条，
  `boxes` = 该图上的框数）；`boxList` = 该画面的**所有框** `[{ label, rect: [x, y, w, h] }]`
  （归一化；按 (label, rect) 稳定排序，供前端在缩略图上画框/列标注；单框画面也有 1 条）；
  `image` 是长边 ≤480 的 JPEG dataURL（质量 75），`width/height` 是
  **原图**像素尺寸（`rect` 相对它归一化），`source` 是相对工作区路径（如 `探索/templates/战斗_ai0.png`）；
  选择策略：先每类取 1 张（按 label 排序），不足 12 再按类轮转补满，缺图/读不出的跳过；
- `sources[]`：`{ workflow, path, examples, classes }`（按工作流名排序，只列有示例的工作流），
  前端据此展示「训练数据来自哪些工作流、各多少张」；
- 导出结构：`images/{train,val}/img_0001.jpg`、`labels/{train,val}/img_0001.txt`
  （YOLO `cls cx cy w h`，6 位小数；**一张画面多框就写多行**）、`data.yaml`
  （`path` / `train` / `val` / `names`，类别 id 按 label 排序）、`meta.json`（生成时间、来源工作流、
  每类统计、`frames`/`images`/`boxes`、`multiBoxFrames`/`multiBoxes`、warnings）；
- 切分：`valRatio` 默认 `0.2`（训练/验证默认 **80/20**），必须为 `0 < valRatio < 1` 的有限数值；
  布尔值、字符串、`null`、NaN/Infinity 均拒绝。按去重后的**画面数**计算验证数量：
  `N >= 2` 时为 `clamp(round(N * valRatio), 1, N-1)`（Python round，半数取偶）；
  例如 10 张图默认 8/2，`valRatio=0.3` 为 7/3，也支持大于 50% 的验证比例。
  切分确定性且同一画面的所有框始终在同一个 split，绝不复制训练图充当验证图。
  在固定数量下尽力保留每类 train/val 覆盖；稀少类、类别共现及比例限制可能使完整覆盖不可行，
  此时 `warnings` 明确提示，不能将其视为每类覆盖保证。仅 1 张图时全部进入 train、val 为空并提示补图；
  PNG 统一转 JPEG（默认质量 92）。

### 独立训练数据集：`training.dataset.*`

模型训练入口与工作流 AI 识别素材分离。数据集位于 `<config>/training-datasets/<uuid>/`，
不依赖设备、活动工作区或识别器；不会自动扫描、导入或改写已有工作流标注。

| 方法 | 参数 | 返回 |
|---|---|---|
| `training.dataset.list` | `{}` | `{ datasets: [{ id, name, updatedAt, images, boxes }] }` |
| `training.dataset.create` | `{ name }` | `{ id, name, images: [], annotations: [] }` |
| `training.dataset.load` | `{ id, requestId? }` | `{ id, name, annotationSnapshot, mediaSessionId, recordings?, samples? }` |
| `training.dataset.save` | `{ id, annotationSnapshot }` | `{ id, name, images, boxes }`（仅统计，不回传图片） |

提供 `requestId` 时，加载期间推送 `training.dataset.load.progress` 通知：
`{ requestId, datasetId, phase, completed, total }`。前端必须先订阅，再请求，并按 requestId + datasetId 隔离并发加载。
`metadata` 与 `recordings` 阶段无法计量，`completed/total` 为 null，不显示百分比；
`assets` 的 total 是图片与模板样本按文件路径去重后的实际资源数，初始为 0/total，每读完一项加 1；
只在 assets 阶段显示素材读取百分比（不是整个打开流程的百分比）。
`complete` 仅在加载成功时发出，之后前端接收响应并准备编辑器；失败不会发 complete。
未提供 requestId 的旧调用不推送进度，返回结构兼容。

`annotationSnapshot` 为 `{ images: [dataURL], annotations: [{ imageId, label, rect, width, height }] }`。
图片按池索引引用；保存支持精确空对象 `{ images: [], annotations: [] }` 清空标注。
图片资源先写入，清单原子替换；识别参考样本不接受为训练数据。

录制资源采用**不可变 bundle 只读挂载**：`training.dataset.load` 只校验 bundle 的 v1 manifest /
SQLite 完整性，然后把 `recordingId -> bundle 内绝对路径` 注册到本次媒体会话，**不复制任何 SQLite**，
返回的 `recordingId` 与保存时一致（不再每次打开都换新 ID，前端无需重映射）。读取走
`file:...?mode=ro`；`recording.dropFrames` 先 copy-on-write 到会话临时目录再改，`recording.delete`
只解除挂载、绝不删除 bundle 文件；媒体会话关闭只删临时副本。未变更的录像在再次
`training.dataset.save` 时复用原 bundle（不新增 159MB 副本），只有 COW 后内容变化才写新 bundle；
load/save 成功后引擎会回收本数据集中既不被当前 manifest、也不被任何活跃媒体会话引用的旧
`recordings/<id>`（新写入的 bundle 有宽限期，宁可不删也不误删）。时间轴缩略图用
`recording.thumbAt`（见上文），避免把整帧 base64 当缩略图传。

`model.dataset.preview` 与 `model.train.start` 可携带相同 `annotationSnapshot`，完全使用请求快照，
不回退工作区扫描。预览返回 `annotationSnapshot: true` 和 `root: "当前标注"`；旧引擎缺少确认字段时
客户端阻止训练并提示重启。训练快照必须非空，来源固定 `当前标注`；选中类别仅作用于该快照。
遗留无快照 RPC 保持兼容，但新的独立训练入口始终发送当前数据集快照。

### 工具内训练：`model.train.start` / `model.train.status` / `model.train.cancel`

在工具里直接训练（pivot v1，不做导出）：引擎把当前工作区数据导到内部临时目录 → 起训练子进程
（ultralytics）→ 进度走 `model.train.progress` 通知 → 训练完把 `best.pt` 注册成模型目录里的
`<name>.pt`（同名 `<name>.json` 是登记表：`schemaVersion: 2`、`source: "trained"`、
`modelType: "fixed"`、`classes`；类型/类别不再由前端或文件名推断）。

| 方法 | 参数 | 立即返回 | 说明 |
|---|---|---|---|
| `model.train.start` | `{ name?, baseModel?, base?, epochs?, imgsz?, batch?, device?, classes?, sources?, valRatio?, annotationSnapshot?, imageSources?, method?, mergeClasses?, splitBy?, classifier? }` | `{ jobId, name, method }` | 立刻返回、后台训练；同一时刻只能有一个任务（再开报「已有训练任务在运行」）；`baseModel` 可为内置基座或已有模型名（增量训练） |
| `model.train.status` | `{ jobId? }`（缺省 = 当前/最近任务，没有返回 `null`） | `{ jobId, state, method, epoch, epochs, progress, metrics?, history, dataset, model?, report?, error? }` | 查运行态（`state` 见下）；`history[]` 是每 epoch 曲线点 `{ epoch, mAP50?, mAP50_95?, precision?, recall?, loss? }`；`dataset` = `{ images, classes }`；`model` 是注册到模型目录的文件名 |
| `model.train.cancel` | `{ jobId }` | `{ cancelled }` | 取消（terminate→kill），临时目录/半成品清理；已结束的返回 `false` |

- **训练范围（v3.1，可选）**：`classes` 只训练选中的类别（默认全部；`[]` 报「至少选择一个类别」；
  必须 ⊆ `model.dataset.preview` 的类别，否则报「类别 X 不在当前数据里」）；`sources` 只用选中的
  工作流（取值 = `preview.sources[].workflow`；默认全部，不存在的名字忽略并 warning）；
  数据集构建时只导出选中类别/来源的框，`data.yaml.names` 只含选中类别；
- **增量训练（v3.1）**：`baseModel` 为 `"yolo11n"`/`"yolo11s"`（默认 `yolo11n`，不存在时由 ultralytics
  自动下载）或 models 目录里已有模型名（如 `model-20261027-1159.pt`）——后者直接把
  `<组件 models>/<baseModel>` 当初始权重继续训练（不复制），新模型元数据记录
  `parentModel`，`model.list`/`yolo.models.details[].parent` 可见来源链；非法/不存在的 baseModel
  在 start 时同步报中文错误；原 `base` 参数保留兼容（等价 `baseModel`）；
- 参数默认值/范围：`epochs=100`（1..200）、`imgsz=640`（480/640/800/960/1280）、`batch=8`（1..32）、
  `device=auto`（auto/cpu/cuda）、`valRatio=0.2`（有限数值，严格在 0 和 1 之间，拒绝布尔值；
  原样用于内部数据导出，切分规则同 `model.dataset.export`）；`name` 只能含 `[A-Za-z0-9._-]`，缺省 `model-<YYYYmmdd-HHMM>`，
  重名自动加 `-2`/`-3`；
- 状态机：`preparing → dataset → training → saving → done`，异常分支 `cancelled` / `failed`
  （`failed` 带 `error` 文案）；超时按 `epochs × 数据量` 估算，下限 10 分钟；
- 通知 `model.train.progress`：`{ jobId, state, epoch, epochs, progress, metrics?, message? }`
  （与 yolo/ocr 一致 `progress` 是 0~100；节流 ≤2 次/秒，状态变化立即发）。`metrics` 含
  `mAP50/mAP50_95/precision/recall` 与训练 loss `loss/box_loss/cls_loss/dfl_loss`（有才带）；
  **完整 history/dataset 只在 `model.train.status` 返回**，progress 通知保持轻量；
- **训练宿主**（训练依赖不在引擎 venv，必须独立进程）按顺序解析：
  1. 已装组件的 manifest `capabilities` 含 `"train"` → `<组件 exe> --train --job <job.json>`；
  2. 环境 `GAMEPILOT_YOLO_TRAINER_PYTHON` 指向已安装 ultralytics 的 Python；未设置时自动探测默认位置
     `%APPDATA%\gamepilot\trainer-venv\Scripts\python.exe`（Windows）/ `$XDG_DATA_HOME/gamepilot/trainer-venv/bin/python`（Linux）/
     `~/.local/share/gamepilot/trainer-venv/bin/python` → `<python> engine/packaging/yolo_train_entry.py --job <job.json>`，
     入口脚本用 `GAMEPILOT_YOLO_TRAINER_ENGINE_SRC`（缺省按脚本位置推 `engine/src`）注入 `sys.path`；
     **打包版（Tauri sidecar）没有 `engine/src`**：`packaging/yolo_train_entry.py` 与
     `trainer-src/gamepilot`（`core` 源码）随 sidecar 一起打包，运行时从 `sys._MEIPASS` 解析
     （见 `core/training/training_jobs.py` 的 `frozen_bundle_dir` / `trainer_entry_path` / `trainer_engine_src`），
     所以安装版同样能走 trainer venv fallback；
  3. 都没有 → 报「需要可训练环境：设置 GAMEPILOT_YOLO_TRAINER_PYTHON 指向已安装 ultralytics 的 Python，
     或安装支持训练的 AI 组件」；
- 准备训练环境（一次性，约 250MB 下载）：`python -m venv %APPDATA%\gamepilot\trainer-venv` 后
  `%APPDATA%\gamepilot\trainer-venv\Scripts\pip install ultralytics`；引擎会自动发现它，无需设环境变量；
- 注意：当前组件 0.2.0 的 `_internal` 是推理裁剪版（缺 `torchgen` 等），**不能**当训练环境，
  需要完整的 ultralytics venv（或重新构建带训练依赖的组件；`build_yolo_component.py` 已支持 `--train` 入口与
  `capabilities: ["infer","train"]`，重新打包后即可免 venv）。
- 已发布组件的训练入口参数缺陷（如 `0.2.1-stdout-fix`：manifest 声明 `train`，exe 却只认 `--job`）
  由 `core/training_jobs.BROKEN_TRAIN_COMPONENTS` 硬编码识别：一律不走组件原生训练，有 trainer venv
  就走 fallback、没有就报上面第 3 条的中文指引，不会再把 argparse 退出码 2 当成"训练失败"。

### 定位 + 分类器：训练方法与 `classifier.*`

「定位 + 分类器」= 两个**独立**训练任务、两个独立产物（单任务锁，需先后训练）：

1. **定位器**：`model.train.start { method: "yolo", mergeClasses: true }`，导出时所有选中类别合并成单类 `目标`
   （同一画面同一位置重复的框只留一个），产物仍是 `<name>.pt` + `<name>.json`，登记多一个
   `role: "locator"`（`classes` 固定 `["目标"]`；`yolo.models.details[name].role` 透传；worker 加载权重后重写登记也不会丢）。
   缺省名 `loc-<YYYYmmdd-HHMM>`。建议 `imgsz: 960`、类别全选（子集会让未选中类别的目标变成负样本、压低召回）。
2. **分类器**：`model.train.start { method: "classifier" }`，在训练 venv 里训一个小 CNN（`tinycnn-v1`，约 8 万参数），
   导出 ONNX（opset 17，`dynamo=False`），登记到 `config_dir()/classifiers/`（不在 YOLO 的 `models/` 里，也不依赖 AI 组件）。
   缺省名 `cls-<YYYYmmdd-HHMM>`。

`model.dataset.preview` / `model.train.start` **共同新增**（都可选，缺省行为与以前一致）：

| 参数 | 说明 |
|---|---|
| `imageSources` | `(null \| { recordingId: string, frameIndex: int≥0 })[]`，与 `annotationSnapshot.images` **等长**（否则报「imageSources 必须与 images 一一对应」）；只能与 `annotationSnapshot` 一起传；`recordingId` 只用于相等比较（决定来源组 `rec:<recordingId>`；没有来源的图片各自成组 `img:<imageId>`）。`annotationSnapshot` 本身的严格键集合不变 |
| `method` | `'yolo'`（默认）\| `'classifier'`；preview 用它选 blocker 口径 |

`model.train.start` **新增**：

| 参数 | 说明 |
|---|---|
| `method` | `'yolo'`（默认）\| `'classifier'` |
| `mergeClasses` | 布尔，默认 `false`；仅 `method=yolo`（定位器）；与 `method=classifier` 同用报「mergeClasses 只用于 YOLO 定位器」 |
| `splitBy` | `'frame'` \| `'group'`；缺省 yolo→`frame`（现状：按画面）、classifier→`group`（按来源录像整组切分） |
| `classifier` | 仅 `method=classifier`：`{ inputSize?: 'auto' \| [48,48] \| [32,96] \| [64,64] \| [96,32], color?: 'rgb' \| 'gray', pad?: 0..0.3, augment?: 'standard' \| 'light' \| 'none', seed?: int }`，缺省 `auto / rgb / 0.05 / standard / 1234`；多余键报错 |

`method=classifier` 的其余规则：`epochs` 默认 **30**（1..200）；`batch` 默认 **64**（**8..256**）；`imgsz` 忽略；
`baseModel` / `base` 传非空 → 「分类器暂不支持增量训练」；选中类别 `<2` → 「分类器至少需要 2 个类别」；
`name` 同 `[A-Za-z0-9._-]+` 且不能以 `.report` 结尾，重名加 `-2`；`device` / `valRatio` / `classes` / `sources` 同上。

**来源组切分**（`splitBy:'group'`，yolo 与 classifier 共用）：整组进 val 或整组进 train；代价 = `10×(val 缺类数) + 10×(train 缺类数) + |val 框占比 − valRatio|`
（每类希望在 val 里至少有 `min(5, ⌊总数/2⌋)` 个框，在 train 里至少有 1 个）；≤12 组枚举全部非空真子集、更多组贪心 + 单组交换修复，并列取字典序最小（确定性）。
只有 1 个来源组：退化为时间块（按 `frameIndex` 取末尾 `valRatio` 的连续帧，`fallback: "frame-block"`；没有帧序号 `fallback: "frame-random"`）；
每张图自成一组（无 `imageSources`）：按画面切分（`fallback: "image"`）。退化路径都会在 `warnings` 提示「指标偏乐观」。

**preview 新增字段**：`groups: [{ id, images, boxes }]`（来源组，yolo/classifier 都返回）、`hardBlockers: string[]`。
`method:'classifier'` 时 blocker 按**框数**：任一类别框数 `<20` → 软提示（进 `blockers`，仍可训练）；类别数 `<2` 或任一类别框数 `<5` →
硬 blocker（同时进 `hardBlockers`，`ready:false`）。`method:'yolo'` 口径与以前一致（每类画面数 `<20`）。

**进度 / 状态**：`model.train.progress` 与 `model.train.status` 增加 `method`（始终）与 `report`（仅 `state:"done"`、classifier）；
子进程的阶段文字（「导出 ONNX」「一致性校验」…）以 `message` 发出（状态不变；带 `message` 的通知不节流）。
classifier 的 `metrics` / `history[]` 点：`{ loss, accuracy, valLoss?, valAccuracy? }`（0..1；`accuracy` 为带增强的训练批准确率，没有验证集时省略 `val*`）。
`dataset` 摘要 `{ images, classes, valFallback }`，classifier 额外 `boxes`、`groups`（来源组数）、`split: { by, trainGroups, valGroups, fallback }`。
classifier 超时 = `max(300s, epochs × 框数 × 0.01s)`。

**分类器报告 `report`**（同时落盘 `<name>.report.json`，`classifier.report` 返回同一对象）：

```jsonc
{ "method": "classifier", "classes": ["10", "2"], "inputSize": [32, 96], "color": "rgb", "pad": 0.05,
  "params": 80639, "onnxBytes": 324355, "opset": 17, "epochs": 30,
  "train": { "samples": 1599, "accuracy": 0.995 },
  "val": { "samples": 452, "frames": 23, "groups": ["rec:907e…"], "accuracy": 0.981, "macroF1": 0.97 },
  "perClass": [{ "label": "A", "support": 44, "correct": 43, "accuracy": 0.977, "precision": 0.98, "recall": 0.977, "lowSupport": false }],
  "confusion": { "labels": ["10", "2"], "matrix": [[1, 0], [0, 1]] },   // 行=真实，列=预测（验证集）
  "windowSize": { "median": [77, 255], "p10": [42, 57], "p90": [102, 256], "aspect": 0.3 },   // 全部训练框的原图像素尺寸
  "split": { "by": "group", "trainGroups": [], "valGroups": [], "fallback": null },
  "warnings": [], "inferMsPer100": 4.8 }
```

`support < 5` → `lowSupport: true`；`support = 0` → `accuracy: null`（`val.accuracy` / `macroF1` 只统计有支持样本的类，没有验证样本时为 `null`）。
导出的是**最后一个 epoch** 的权重，不用验证集挑 epoch（验证指标无偏）。

**分类器登记表（`classifier.*`）**——目录 `config_dir()/classifiers/`：`<name>.onnx`、`<name>.json`（元数据，最后写入）、`<name>.report.json`。
`<name>.json`：`{ schemaVersion: 1, kind: "classifier", arch: "tinycnn-v1", classes, inputSize: [w,h], color, pad, input: { name: "input", layout: "NCHW", channelOrder: "RGB", range: "0-1", normalizedInModel: true }, output: { name: "logits" }, opset: 17, params, windowSize, metrics: { valAccuracy?, trainAccuracy }, trainedOn: { frames, boxes, groups }, source, createdAt }`；
ONNX 输入 `input` `[N,3|1,H,W]` float32 0–1（归一化 `(x-0.5)/0.25` 已在模型内），输出 `logits` `[N,C]`（softmax 在引擎侧）。读取时校验（缺字段 / 损坏 / `.onnx` 不在 = 未登记）。

| 方法 | 参数 | 返回 |
|---|---|---|
| `classifier.models` | `{}` | `{ models: ClassifierDetail[], dir }`；`ClassifierDetail = { name, classes, inputSize: [w,h], color, pad, windowSize?: { median, p10, p90 }, metrics?: { valAccuracy?, trainAccuracy? }, createdAt?, sizeMb?, params? }` |
| `classifier.report` | `{ name }` | 完整训练报告；分类器不存在报「分类器不存在」，没有报告文件报「分类器没有训练报告」 |
| `classifier.remove` | `{ name }` | `{ removed: true, models }`；不存在报「分类器不存在」 |

**训练子进程协议**（stdout NDJSON，UTF-8；分类器与 YOLO 共用解析循环）：`{"type":"progress","epoch","epochs","metrics"}`、
`{"type":"log","message"}`（阶段文字）、`{"type":"report","report":{…}}`（done 之前恰好一条）、
`{"type":"done","model":"<out>/<name>.onnx","meta":"<out>/<name>.json"}`（YOLO 为 `{"type":"done","model":"<best.pt>"}`）、`{"type":"error","message"}` + 退出码 1。
`packaging/yolo_train_entry.py` 按 `job.json.method` 分发（`classifier` → `core/training/classifier_trainer.py`，缺省 / `yolo` → `yolo_trainer.py`）。

**分类器训练宿主**：只走 trainer python（`GAMEPILOT_YOLO_TRAINER_PYTHON` 或默认 `%APPDATA%\gamepilot\trainer-venv`），**跳过**组件 exe `--train`（组件里没有分类器训练代码）；
找不到报「分类器训练需要装有 torch 的训练环境…」。训练进程启动时预检 `torch / numpy / cv2 / onnx`，缺哪个报哪个并给出可复制命令，例如：
`训练环境缺少 Python 包：onnx。请在终端运行："<trainer python>" -m pip install onnx`。装了 `onnxruntime` 才做「导出 ONNX 与 PyTorch logits 一致性校验」（最大差 `<1e-3`），否则只发一条 log 跳过。

### 示范数据采集：`dataset.save`

把「用户自己玩出来的画面 + 当时按住的键」落盘，供后续整理训练数据；不执行任何输入。

| 方法 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `dataset.save` | `{ action: "start", task?, keyBindings?, intervalMs? }` | `{ datasetId, dir }` | 新建 `<config>/datasets/<datasetId>/`（含 `frames/`、`meta.json`） |
| `dataset.save` | `{ action: "append", datasetId, index, frames: [{ image, action, t }] }` | `{ count }` | 每帧写 `frames/NNNNNN.jpg`，并向 `actions.jsonl` 追加 `{ index, t, action, frame }`；单次最多 60 帧、单帧 ≤4MB |
| `dataset.save` | `{ action: "stop", datasetId, count }` | `{ dir, count }` | 回写 `meta.json` 的 `count` / `finishedAt` |

`datasetId` 只允许字母数字、`_`、`-`（1..64 位），防止路径穿越；未知数据集直接报错。

回放（只读，同一目录格式）：

| 方法 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `dataset.list` | `{}` | `{ datasets: [{ datasetId, task, count, startedAt, dir }] }` | 按开始时间倒序 |
| `dataset.read` | `{ datasetId }` | `{ meta, samples: [{ index, t, action, frame }] }` | `samples` 即 `actions.jsonl` 内容 |
| `dataset.frame` | `{ datasetId, index }` | `{ index, image }` | `image` 为 base64 JPEG |

### 卡键兜底：`device.release`

| 方法 | 参数 | 返回 | 说明 |
| --- | --- | --- | --- |
| `device.release` | `{ deviceId }` | `{ ok: true }` | 释放该设备**所有**实时输入 owner 的触点/按键。与 `device.input` 在同一有序队列，不会抢在待发送的按下之前；释放失败的触点保留在会话里，下次可重试 |

### 导航地图：`nav.map.*` / `nav.capture` / `nav.stitch` / `nav.scan.*

自动寻路的地图能力：把一张地图截图（从设备抓帧 / 从本机导入 / 多张重叠截图拼接 / 小地图持续采集）
存成导航地图，叠加灰度 / 二值化 / 反相 / 去噪处理，并保存路点。地图不依赖设备会话，重连 / 重启引擎后仍在。

- **存储位置**：`<config_dir>/nav-maps/<id>/`。`map.png` 是原图（长边超过 8192 时先等比缩到 8192），
  `navmap.json` 是元数据（**不含图片**）。`<id>` = `uuid4()` 的 32 位小写 hex；从路径反解时强校验
  `^[0-9a-f]{32}$`，非法 id（如 `..`）直接拒绝，防目录穿越。
- **地图 JSON 形状**（`nav.map.create` / `import` / `load` / `save` / `stitch` / `nav.scan.stop` 返回的 `map`）：
  `{ id, name, width, height, createdAt, updatedAt, processing, waypoints: [{ id, name, x, y }], minimapRoi }`。
  `processing` 字段见下条。`createdAt` / `updatedAt` 是 ISO 8601 UTC 字符串；`x / y` 是地图像素坐标
  （整数，clamp 到地图内）；waypoint 上限 500，id 重复 / 缺失时引擎自动补（`wp-<8 位 hex>`），
  名字为空则填「路点 N」；坏字段一律回落默认值。
- `minimapRoi`：小地图采集用的归一化选区 `[x, y, w, h]`（0..1，`x+w`、`y+h` ≤1），没采集过为 `null`；
  `nav.map.save` 可写；坏值 / 缺省回落 `null`。
- `processing`（默认等于原图）：
  - `grayscale` / `denoise` / `invert`：转灰度、3×3 中值去噪、最后反相；
  - `threshold`：`> 0` 时二值化（`0` = 不做），clamp 0..255；
  - 黑白：`bwRed` / `bwYellow` / `bwGreen` / `bwCyan` / `bwBlue` / `bwMagenta`，-100 压暗、0 不变、
    +100 提亮（clamp -100..100），按色相把像素分配到六个颜色通道再调整其灰度（类 Photoshop「黑白」）；
  - 色阶：`levelBlack` / `levelWhite`（输入黑场/白场，clamp 0..254 / 1..255，若黑场 ≥ 白场则回落
    0/255）、`levelGamma`（0.1..9.99，> 1 提亮中间调）、`levelOutBlack` / `levelOutWhite`（输出范围）。

  处理顺序固定 **去噪 → 黑白 → 色阶 → 二值化 → 反相**；任一项需要灰度（黑白权重非零 / 有色阶 /
  二值化 / 勾了灰度）时输出灰度。输出统一 3 通道 BGR（前端可直接 `<img>` 显示并保存）。
  `nav.map.preview` 省略 `processing` 时沿用地图已保存的处理参数。

| 方法 | 参数 | 返回 |
|---|---|---|
| `nav.map.list` | `{}` | `{ maps: [{ id, name, width, height, waypointCount, updatedAt }] }`（按 `updatedAt` 倒序） |
| `nav.map.create` | `{ name, image }`（`image` 是 data URL） | `{ map }`；解码失败报「图片解码失败」 |
| `nav.map.import` | `{ name, path }` | `{ map }`；读不到报「读不到图片：<path>」（中文路径安全） |
| `nav.map.load` | `{ id }` | `{ map, preview, previewWidth, previewHeight }`；`preview` 是按 `map.processing` 处理后的 PNG data URL（长边 ≤1600） |
| `nav.map.save` | `{ id, patch }`（`patch` 可含 `name` / `processing` / `waypoints` / `minimapRoi`） | `{ map }`；只落盘元数据，不重写原图 |
| `nav.map.delete` | `{ id }` | `{ ok: true }` |
| `nav.map.preview` | `{ id, processing }` | `{ preview, previewWidth, previewHeight }`；只预览、不落盘 |
| `nav.map.pixel` | `{ id, x, y }` | `{ x, y, rgb: [r, g, b], hex, gray }`；取**原图**像素（不受 `processing` 影响，取色器用），坐标 clamp 到图内，非数字报「取色坐标无效」 |
| `nav.map.preset` | `{ id, preset }`，`preset` 为 `auto` / `default` | `{ processing }`；`auto` 按原图算出色阶拉伸（2%/98% 分位）+ Otsu 二值化阈值，`default` 返回默认参数。只算不存，由前端填进处理参数；未知预设报「未知的处理预设：<x>」 |
| `nav.capture` | `{ deviceId, roi? }` | `{ image, width, height }`；当前设备最新画面 JPEG（质量 90）；给了 `roi` 就返回裁剪后的画面（框选预览用）；没画面报「设备还没有画面，请先连接设备并出图」 |
| `nav.stitch` | `{ name, images: [data URL, ...] }` | `{ map, preview, previewWidth, previewHeight }`；解码所有图后拼接并直接建图 |
| `nav.scan.start` | `{ deviceId, roi: [x, y, w, h] }` | `{ scanId }`；ROI 归一化到设备帧；太小 / 越界中文报错；同一设备已有扫描报「该设备已在采集小地图」 |
| `nav.scan.status` | `{ scanId }` | `{ scanId, active, frames, placed, width, height, preview, previewWidth, previewHeight, elapsedMs, error }`；`preview` 是当前累积地图 PNG data URL（长边 ≤900），没图时 `preview = null`、宽高 0 |
| `nav.scan.stop` | `{ scanId, name }` | `{ map, preview, previewWidth, previewHeight }`（同 `nav.map.load`）；先停线程取最终图，图空 / 最长边 <64 报「没有采到有效地图，请确认小地图选区正确后重试」；建图后把 ROI 写进 `minimapRoi` |
| `nav.scan.cancel` | `{ scanId }` | `{ ok: true }`；丢弃本次采集 |
| `nav.route.plan` | `{ id, waypoints: [{ x, y }], walkableThreshold? }` | `{ mapId, route: [[x, y], ...], length }`；应用地图已保存的图像处理配置后，灰度 ≥ `walkableThreshold`（缺省 96，clamp 0..255）为可走，8 邻域 A\*，斜向不穿墙角；少于 2 个路点、坐标无效、两点不连通或搜索超过 40 万节点报中文错误；只读，不改地图 |
| `nav.pose` | `{ id, image?, deviceId?, roi? }`：`image` 为小地图帧 data URL；缺省时优先用入参 `roi`，否则用地图 `minimapRoi`，从 `deviceId` 当前帧裁剪 | `{ mapId, found: true, x, y, score }` 或 `{ mapId, found: false }`；`TM_CCOEFF_NORMED` ≥ 0.5 且通过纹理与竞争峰检查才算定位，纯色/低纹理和重复候选拒绝返回位置；坐标为小地图中心在地图上的像素位置，仅适用于同尺度同方向；只读。地图无选区、设备无画面报中文错误 |
| `nav.facing` | `{ id, image?, deviceId?, color?: [r,g,b], roi?, config? }`；`config` 为当前完整朝向编辑值，仅本次检测使用；`image` 为选区 data URL，否则按入参 `roi` 或朝向配置 `roi` 裁剪设备当前帧 | `{ mapId, found, image, width, height, angle?, raw?, pixels?, area?, tip?, centroid?, bbox? }`；`image` 是与检测输入一致的无损 PNG（未找到也返回），覆盖标记坐标相对该图；颜色/双极性分割、区域限制和箭头形状筛选，不可信或候选歧义返回 `found=false`。角度 0°=上，方向与偏移按配置；只读，不修改地图 |
| `nav.facing.sample` | `{ id, image?, deviceId?, x, y }`；坐标为归一化 0..1 | `{ rgb: [r,g,b], hex }`；优先在前端展示的选区快照 `image` 上取 5×5 邻域颜色，避免跨帧误取；旧客户端未传图时兼容设备当前帧坐标 |

- **ROI**（`nav.scan.start` / `nav.capture.roi`）：归一化 `[x, y, w, h]`，四个有限数字，`0 ≤ x,y`、
  `w,h > 0`、`x+w ≤ 1`、`y+h ≤ 1`；任一边 `< 0.02` 报「小地图选区太小，请重新框选」，其它非法报
  「小地图选区无效，请在画面内重新框选」。未知 / 已结束的 `scanId` 报「扫描不存在或已结束」。
- **采集 / 拼接算法**（`nav.scan.start` 后后台每帧增量拼接，不阻塞 RPC；`nav.stitch` 用同一套核心）：
  用户框什么就拼什么，**不假设**小地图、中心箭头或固定掩码。第一帧放原点；后续每帧用整帧灰度在
  「已拼画布预测位置附近」做归一化互相关，粗匹配（降采样）取若干候选峰，再在原分辨率精修，并始终把
  「上一帧位置 + 上一次位移」也当候选；最终只看**真实重叠像素**上的相关系数 ≥0.6、重叠 ≥25%、
  重叠区纹理标准差 ≥3 才放置，周期性纹理里分数并列时取离预测位置最近的。位移 <1px 视为没动。
  同一位置多帧取均值，会动的前景自然淡化；没人看过的位置就是未知（黑），不补洞不抹平。画布长边超过
  4096 记录 `error`「地图超过 4096×4096，已停止采集」并停止增长；连续 ≥8 帧配不上提示
  「拼接不上：请让相邻画面保持重叠，并确认画面方向没有变化」，再配上即自动清除。- `nav.stitch` 要求：2~16 张、按拍摄顺序、**相邻两张重叠 30% 以上**；引擎取后一张中心 40% 区域
  （最小 32px）在上一张灰度图上做 `TM_CCOEFF_NORMED` 模板匹配估平移（不够再试中心 25%），
  累积全局偏移后按所有帧外接框合成，重叠像素取平均（不是后一张直接覆盖）；结果长边 >8192 时
  整体等比缩小。重叠不足报「第 N 张与上一张重叠区域不足，请保证相邻截图重叠 30% 以上」。

## 5. 错误码

| 码 | 含义 | 触发场景 |
|---|---|---|
| `-32700` | 解析失败 | 不是合法 JSON |
| `-32600` | 请求非法 | 不是对象 / 缺 `method` / `params` 不是对象 |
| `-32601` | 方法不存在 | 方法名拼错（错误 `data.known` 会列出所有可用方法） |
| `-32602` | 参数非法 | 字段缺失或类型错误 |
| `-32603` | 引擎内部错误 | handler 抛异常（引擎不会因此退出） |
| `1000+` | 自定义错误 | 需要时在此登记 |

## 6. 版本与变更记录

规则（CONVENTIONS §5.1）：新增可选字段不改版本；删字段 / 改语义 / 改事件名 / 改分帧 = 破坏性变更，必须 `PROTOCOL_VERSION += 1` 并在此登记。

| PROTOCOL_VERSION | 日期 | 变更 |
|---|---|---|
| 1 | — | 初版：`engine.ping` / `engine.info` / `engine.shutdown` + `engine.ready` 通知；NDJSON 分帧 |
| 1 | — | 新增 `device.list`（Android 发现 + Mock），未新增版本号：纯新增方法，向后兼容 |
| 2 | 2026-10-12 | **删除不再走回收站**：`workflow.delete` / `workspace.remove {deleteFiles:true}` 改为真删除；响应字段 `trashed` → `removed`，`workspace.list/add/remove` 去掉 `trashRoot`（破坏性：删字段） |
| 2 | 2026-10-18 | 新增 `run.step`（单步）与 `run.resumed` 通知；`run.resume` / `run.breakpoint` 补文档（纯新增，向后兼容） |
| 3 | 2026-10-18 | 新增 `record.ocr`（OCR 识别器，spec `type: "ocr"`）；识别器类型从 `template`/`color` 扩到 `template`/`color`/`ocr` |
| 2 | 2026-10-18 | 动作 `swipe` 新增可选 `path`（连续滑动轨迹）/ `hold_ms`（末端保持）；`record.action` 与录制同时支持（纯新增，向后兼容） |
| 2 | 2026-10-19 | 新增 `engine.diagnostics`（环境快照：引擎身份 + adb 路径/版本/5037/adb devices），纯新增 |
| 2 | 2026-10-18 | 新增可选字段/方法（向后兼容，不升版本）：`record.template` 的 `search`、识别器 spec 的 `search`、`recognizer.search` 方法、flow 步骤 `params.search` 覆盖；`engine.frame.detections[]` 增加 `ambiguous` |
| 3 | 2026-10-20 | 步骤新增可选 `params.strategy` / `params.index`（多目标选择）；`engine.frame.detections[]` 增加可选 `candidates`；动作事件 `extra` 增加 `strategy / candidates / picked` |
| 2 | 2026-10-22 | 新增 `window.list`（本机窗口统一枚举，返回可直接连接的 `uri` / `deviceId`）+ Windows 窗口设备 `Windows:///?hwnd=<句柄>`（`channel=win32`，`post=global/message`）；`mac.windows` 与 `Mac://` 保留（纯新增，向后兼容） |
| 2 | 2026-11-11 | 新增 `recognizer.live`（运行时判定快照+原因码，只读）与 `recognizer.probe`（按已保存参数同步试跑，会暂停运行时约 3s）；`engine.frame.detections[]` 增加显示层 1.2s 消抖（空判定沿用上一次非空结果，不影响判定/点击）；`detections[]` 增加可选 `class` / `candidateClasses` / `candidateScores`（AI 多目标逐框显示模型类别名，`label` 仍是识别器名） |
| 3 | 2026-11-11 | 模型类型改为显式登记：`yolo.models.details[].modelType` 取值由 `yoloe`/`detect` 改为 `prompt`/`fixed` 并增加 `registered`（未登记模型没有类型/类别）；`yolo.status.runtime` 增加 `modelRegistered`；`yolo.model.set` / `yolo.model.add` 对未登记模型先做权重检查并写回登记，检查失败不切换/撤销导入（破坏性：`modelType` 语义变更） |

## 7. 手工调试

不启动 GUI 也能验证引擎（stdout 就是协议流）：

```bash
cd engine
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"engine.ping","params":{}}' | uv run python -m gamepilot.rpc
```

期望输出两行：先 `engine.ready` 通知，再 `id=1` 的响应。

Rust 桥的往返也有测试守着：`cd apps/desktop/src-tauri && cargo test`。
