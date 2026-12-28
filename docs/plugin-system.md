# 扩展系统

GamePilot 扩展是**独立进程**，不是嵌入宿主的 iframe 页面。扩展可以自由访问文件、网络、进程、系统 API（包括读取其他进程内存等本机能力），与 GamePilot 通过 stdin/stdout 上的 JSON-RPC 2.0 协作。宿主提供设备/视觉/引擎能力桥，并用宿主自己的 React 组件渲染扩展声明的 UI。

## 1. 扩展包

```text
example.plugin/
  extension.json
  backend.py
  ...
```

`extension.json` 必须位于 ZIP 根目录，清单只接受 `manifestVersion: 2`、`apiVersion: 1`：

```json
{
  "manifestVersion": 2,
  "apiVersion": 1,
  "id": "example.plugin",
  "name": "Example Plugin",
  "version": "1.0.0",
  "publisher": "Example",
  "description": "Short description",
  "homepage": "https://example.com",
  "engines": { "gamepilot": ">=0.2.0" },
  "platforms": ["windows-x64"],
  "runtime": { "type": "python", "entry": "backend.py", "args": [] },
  "contributes": {
    "commands": [{ "id": "refresh", "title": "刷新" }],
    "views": [{ "id": "main", "title": "Example" }]
  },
  "activationEvents": ["onStartup"],
  "checksums": {
    "backend.py": "<sha256>"
  },
  "signature": "ed25519:<spki-der-base64url>:<signature-base64url>"
}
```

字段规则：

- `manifestVersion` 必须为 `2`，`apiVersion` 必须为 `1`；不接受旧字段（`schemaVersion`、`permissions`、`panels` 等）。
- `id` 匹配 `[a-z0-9][a-z0-9._-]{0,63}`；`version` 为 `x.y.z`。
- `engines.gamepilot` 是语义化版本范围（`>= <= > < = ^ ~ *`、空格/逗号/`||`）。
- `platforms` 为 `macos-arm64 / macos-x64 / windows-x64 / linux-x64` 的非空子集。
- `runtime.type` 支持 `python`（入口 `.py`）与 `executable`（包内可执行文件）；`args` 可选。
- `contributes.commands`：命令 ID + 标题；`contributes.views`：视图 ID + 标题。
  视图默认 `kind: "declarative"`（宿主渲染 JSON UI）；也可以声明
  `{ "id": "main", "title": "Example", "kind": "web", "entry": "ui/index.html" }`，
  此时 `entry` 指向包内自包含 HTML，由宿主的隔离 WebView 容器加载（见 §5）。
- `activationEvents` 目前支持 `onStartup`；命令/视图/RPC 调用都会惰性激活扩展。
- `checksums` 覆盖除 `extension.json` 外的所有文件；`signature` 可选（Ed25519，签名内容为去掉 `signature` 后按键排序的 JSON）。
- ZIP 最大 128 MiB，解压后 512 MiB / 4096 个文件；拒绝绝对路径、`..`、符号链接。

安装布局：

```text
<extensions-root>/<id>/
  current.json
  <version>/
  data/          # 扩展数据（storage.json 在这里）
  logs/          # extension.log（stderr 输出）
```

## 2. 扩展进程协议

宿主为每个扩展启动独立进程；stdout 只允许协议 JSON 行，日志写 stderr。协议为 JSON-RPC 2.0（每行一个对象），消息上限 16 MiB。

宿主 → 扩展请求：

| 方法 | 参数 | 说明 |
|---|---|---|
| `lifecycle/initialize` | `{extension, host, dirs}` | 进程启动后一次；`extension:{id,name,version,packageDir}`、`host:{version}`、`dirs:{package,data,logs}` |
| `command/execute` | `{command, args}` | 执行清单命令 |
| `view/render` | `{view, state}` | 返回 `{ui, state?}` |
| `view/action` | `{view, action, values, state}` | 返回 `{state}`（可省略） |
| `rpc/call` | `{method, params}` | 执行自定义 RPC |
| `lifecycle/deactivate` | `{}` | 停止前调用，最多等 5 秒 |

宿主 → 扩展通知：`event`（`{method, params}`，仅订阅过的事件）、`$/cancelRequest`。

扩展 → 宿主请求：`host/call`，参数 `{method, params}`，用于第 3 节宿主能力。扩展 → 宿主通知当前未定义。

环境变量：`GAMEPILOT_EXTENSION_ID`、`GAMEPILOT_EXTENSION_VERSION`、`GAMEPILOT_PACKAGE_DIR`、`GAMEPILOT_DATA_DIR`、`GAMEPILOT_LOG_DIR`、`GAMEPILOT_HOST_VERSION`、`PYTHONUNBUFFERED=1`；Python 扩展的 `PYTHONPATH` 自动包含 SDK 目录。

`python` 运行时：开发态用引擎 Python 解释器运行入口脚本；打包态由引擎 sidecar 的 `--extension-host <entry>` 模式运行。

## 3. 宿主能力（`host/call`）

扩展进程本身拥有当前用户的 OS 权限，可以直接使用文件、网络、子进程、`ctypes`/N-API 等实现读内存、Hook、注入等能力，不受宿主白名单限制。宿主只提供与 GamePilot 集成的接口：

| 方法 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `engine.call` | `{method, params?, timeoutMs?}` | 任意 JSON | 调用引擎任意 RPC 方法（禁止 `extension.*` 与 `engine.shutdown`） |
| `devices.list` | `{}` | `{devices:[{id,name,platform}]}` | 当前已连接设备 |
| `vision.capture` | `{deviceId}` | `{frameId,width,height,image}` | 最新画面 JPEG（base64）；不持有权限沙箱 |
| `storage.get` | `{key}` | `{value}` | 扩展私有 JSON 存储 |
| `storage.set` | `{key, value}` | `{}` | 值序列化后不超过 1 MiB |
| `events.subscribe` | `{methods:[...]}` | `{}` | 订阅引擎通知；支持精确方法名与 `prefix*` |
| `events.unsubscribe` | `{methods:[...]}` | `{}` | 取消订阅 |
| `vision.models` / `vision.detect` / `vision.matchTemplates` / `vision.detectClassify` / `vision.classify` / `vision.chess` / `vision.gomoku` / `vision.go` | 见引擎识别器 | 各视觉服务结果 | 复用引擎已有的通用视觉/棋类识别能力 |
| `device.tap` / `device.swipe` / `device.press` / `device.text` | 设备输入参数 | `{}` | 经宿主串行化设备输入通道 |
| `model.infer` | `{component, input, timeout_ms?}` | 组件结果 | 调用已安装的本地模型组件 |

`engine.call` 让扩展直接使用全部引擎 RPC（设备连接/输入、识别器、工作流、训练、导航等），不再维护一份容易过时的权限白名单。

## 4. Python SDK

SDK 包名 `gamepilot_extension`，随引擎分发：

```python
from gamepilot_extension import Extension

ext = Extension()

@ext.command("hello")
def hello(ctx, args):
    devices = ctx.devices()
    pong = ctx.engine("engine.ping")
    return {"devices": devices, "pong": pong["pong"]}

@ext.view("main")
def main(ctx, state):
    count = int(ctx.storage_get("count") or 0)
    return {
        "ui": {
            "type": "stack",
            "children": [
                {"type": "text", "text": f"count={count}"},
                {"type": "button", "label": "加一", "action": "inc"},
            ],
        },
        "state": state,
    }

@ext.view_action("main")
def action(ctx, action, values, state):
    if action == "inc":
        ctx.storage_set("count", int(ctx.storage_get("count") or 0) + 1)
    return state

@ext.rpc("echo")
def echo(ctx, params):
    return {"echo": params}

@ext.on_event
def on_event(ctx, method, params):
    ...

if __name__ == "__main__":
    ext.run()
```

- 装饰器：`@ext.command(id)`、`@ext.view(id)`、`@ext.view_action(id)`、`@ext.rpc(name)`、`@ext.on_activate`、`@ext.on_deactivate`、`@ext.on_event`。
- `ctx.call(method, params)` 调用第 3 节宿主能力；便捷方法：`ctx.engine(method, params?)`、`ctx.devices()`、`ctx.capture(deviceId)`、`ctx.storage_get/set`、`ctx.subscribe/unsubscribe`。
- `ctx.cancelled` 表示当前请求是否被宿主取消。
- 命令/视图处理函数抛异常时，宿主收到 `{code:-32603, message}`；堆栈只写入扩展日志 stderr。
- 其他语言可直接实现第 2 节 NDJSON JSON-RPC 协议，无需 SDK。

## 5. 声明式 UI

插件不提供 HTML/iframe；通过 `view/render` 返回 JSON UI 树，宿主用 React 渲染。节点类型：

```json
{ "type": "stack", "children": [] }
{ "type": "row", "children": [] }
{ "type": "section", "title": "画面状态", "children": [] }
{ "type": "text", "text": "文本", "muted": false }
{ "type": "button", "label": "刷新", "action": "refresh", "variant": "primary", "disabled": false, "values": {} }
{ "type": "divider" }
{ "type": "image", "src": "data:image/png;base64,...", "alt": "", "maxHeight": 360 }
{ "type": "list", "items": [{ "text": "项", "detail": "说明", "action": "open", "values": {} }] }
{
  "type": "form",
  "action": "save",
  "submitLabel": "保存",
  "fields": [
    { "name": "name", "label": "名称", "kind": "text", "value": "" },
    { "name": "mode", "label": "模式", "kind": "select", "options": [{ "label": "A", "value": "a" }] },
    { "name": "enabled", "label": "启用", "kind": "checkbox", "value": true }
  ]
}
```

- 字段 `kind`：`text / number / select / checkbox / textarea`。
- 宿主负责分组、文字、按钮及表单的主题。只用 `section` 组织确有标题的不同区域；`button.variant` 为 `primary` 或 `secondary`（默认次要）。每个视图至多突出一个主操作，不支持自定义颜色、CSS 或字体。
- 点击按钮/提交表单/列表项动作 → 宿主调用 `view/action`；插件返回新 `state`，宿主用新 `state` 重新 `view/render`。
- 宿主校验节点类型、深度（≤12）、节点数（≤500）、文本/字段/选项上限；图片只允许 `data:image/(png|jpeg|webp);base64,`，≤4 MiB。
- `state` 与动作 `values` 序列化后各 ≤ 256 KiB（超限报 `UI state too large`）。`state` 每次动作都会完整回传，只放小体积结构化数据；截图等图片由 `ui` 的 `image` 节点承载，不要把 base64 塞进 `state`，需要保留的文件写到 `ctx.data_dir`，`state` 只记路径或元数据。

### 5.1 自定义 WebView 视图（可选）

需要复杂交互界面（棋盘、牌桌、图表等）的插件可以声明 `kind: "web"` 视图：

- 包内 HTML 必须自包含（CSS/JS/图片内联），最大 16 MiB（`ui/index.html` 随包分发，仍受 checksums 保护）。
- 宿主把它放进独立隔离的 WebView 容器（`sandbox="allow-scripts"`，无宿主 DOM/Tauri 访问权限）。
- 容器注入 `window.gamepilot`：
  - `context` / `onContextChanged(listener)`：当前活动设备；
  - `invoke(method, params)`：转成 `extension.invoke` 调用扩展 runtime 自定义 RPC。惯例是扩展实现一个 `invoke` RPC 把方法转发到宿主能力（`ctx.call`）。
- 页面主动动作自己在 WebView 内处理；宿主不注入 iframe 之外的任何应用脚本。
- 官方扩展（斗地主 / 中国象棋 / 五子棋 / 围棋 / PerfDeck 性能测试）已按此方式迁移，包位于 `extensions/<id>/dist/`。

## 6. 信任与边界

- 运行时进程与宿主同用户，是**可信本地程序**，不是 OS 沙箱；安装前必须确认来源可信（UI 明确提示）。
- 进程隔离用于故障隔离：单扩展崩溃/超时不影响宿主，宿主可停止并重启。
- 宿主校验清单、checksums、平台/版本兼容性、UI 树与协议消息大小；签名是可选的来源完整性校验。
- 扩展数据/日志目录按扩展 ID 隔离，包目录只读（安装器覆盖前清理旧进程）。

## 7. 引擎 RPC

见 [rpc.md](./rpc.md) 的「工具扩展」：`extension.list / install / remove / enable / rollback / registry / registry.install / command / view / action / invoke`。

## 8. 用 AI 制作并测试扩展

在聊天的 `＋` 或 `/` 菜单开启「插件」。需求卡支持点选和自由回复，「按此实现」确认方案。安装前可展开「查看或编辑实现」修改 Python；「确认安装」才会执行安装，且需要完全权限。审核中的草稿代码不写入聊天历史。

在插件模式、完全权限下，可以对 AI 说「打开计数器」；AI 会在当前工作区打开该面板，不点击控件。也可以手动点安装卡上的「打开插件测试」。普通聊天不能调用这些插件工具。

例如「测试计数器的『加一』，预期出现『计数：1』」：完全权限下，AI 直接执行声明式面板上唯一且可用的同名按钮，测试和复测不再逐次弹窗。操作与手动点击使用同一份面板状态与操作流程。结果卡会区分按钮已执行、执行前后面板变化和断言结果。没有预期时只报告执行及变化；「面板加载通过」也不等于功能测试通过。图片断言只检查面板是否有图片节点，不验证图像是否成功加载或内容是否正确。测试不把原始面板数据、图片和内部状态送给模型。

网页插件可打开，暂不支持自动按钮测试；声明式面板的表单提交和列表项不在此测试范围。演练不会打开插件或执行按钮。AI 查看或操作设备仍使用本会话已有权限、截图外发确认（完全权限下自动放行）、输入锁和演练限制。
