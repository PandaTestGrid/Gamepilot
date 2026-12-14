# 扩展系统 v1

本文是 GamePilot 第三方扩展的唯一稳定契约。第三方开发者只依赖本文、公开 SDK 和仓库中的 schema 文件，不修改宿主源码即可创建、开发、测试、打包、签名、安装、更新、回滚和卸载扩展。

## 核心决定

- 这是对现有扩展系统的**直接改造**，不是兼容层。
- 只接受 `manifestVersion: 1`。旧的 `schemaVersion` v1/v2、旧 Web 桥接、宿主内置面板和旧扩展 API 全部移除。
- 不提供 A/B 两套公开 API。内部迁移可以在单个提交内短暂过渡，但每个阶段结束时只保留一套实现和一套测试。
- v1 以后只做加法；任何破坏性改动都提升 `apiVersion`，并提供迁移说明。
- 实现前先写契约，然后逐阶段完成；每个阶段先补测试、通过测试和静态检查，再进入下一阶段。

宿主基线版本：`0.2.0`。扩展在 `engines.gamepilot` 中声明兼容范围，宿主在安装和启用时校验。

## 1. 扩展包

```text
example.plugin/
  extension.json
  ui/
    index.html
  backend.py
  assets/
```

`extension.json` 是唯一清单文件，必须位于 ZIP 根目录。

### 1.1 清单格式

```json
{
  "manifestVersion": 1,
  "apiVersion": 1,
  "id": "example.plugin",
  "name": "Example Plugin",
  "version": "1.0.0",
  "publisher": "Example",
  "description": "Short description",
  "homepage": "https://example.com",
  "engines": { "gamepilot": ">=0.2.0" },
  "platforms": ["macos-arm64"],
  "permissions": ["storage"],
  "runtime": {
    "type": "python",
    "entry": "backend.py"
  },
  "contributes": {
    "panels": [
      {
        "id": "main",
        "title": "Example",
        "entry": "ui/index.html"
      }
    ],
    "commands": [
      { "id": "refresh", "title": "刷新" }
    ]
  },
  "activationEvents": ["onStartup"],
  "checksums": {
    "backend.py": "<sha256>",
    "ui/index.html": "<sha256>"
  },
  "signature": "ed25519:<spki-der-base64url>:<signature-base64url>"
}
```

字段规则：

| 字段 | 必填 | 规则 |
|---|---|---|
| `manifestVersion` | 是 | 只能是整数 `1` |
| `apiVersion` | 是 | 只能是整数 `1` |
| `id` | 是 | `[a-z0-9][a-z0-9._-]{0,63}` |
| `name` | 是 | 非空字符串，最多 128 字符 |
| `version` | 是 | `x.y.z`，不允许预发布/构建后缀 |
| `publisher` | 否 | 最多 128 字符 |
| `description` | 否 | 最多 500 字符 |
| `homepage` | 否 | 只允许 HTTPS URL |
| `engines.gamepilot` | 是 | 语义化版本约束，支持 `>= <= > < = ^ ~ *`、空格/逗号组合、`\|\|` |
| `platforms` | 是 | 非空、不重复；取值见 1.2 |
| `permissions` | 是 | 不重复；只能使用第 3 节权限名，可以为空数组 |
| `runtime` | 否 | `{type: "python", entry: "<相对路径>.py"}`；v1 只支持 Python |
| `contributes` | 否 | 可包含 `panels` 和/或 `commands`，不能为空对象 |
| `contributes.panels` | 否 | `id`、`title`、`entry`；`entry` 必须是包内 HTML |
| `contributes.commands` | 否 | `id`、`title`；声明命令必须存在 `runtime` |
| `activationEvents` | 否 | v1 只允许 `onStartup`；没有 `runtime` 时不能声明 |
| `checksums` | 是 | 覆盖除 `extension.json` 外所有包内文件，值为小写 SHA-256 |
| `signature` | 否 | `ed25519:<公钥 SPKI DER base64url>:<签名 base64url>` |

清单不接受未知字段。`schemaVersion`、`renderer`、`view`、`location`、`component`、`modelComponent`、`command.panel` 都是已删除字段，出现即拒绝安装。

签名内容为去掉 `signature` 后、递归按键排序的 JSON；校验规则沿用现有 Ed25519 实现。无签名包可以本地安装；一旦带签名，签名或内容被改动即拒绝安装。

### 1.2 平台标识

```text
macos-arm64
macos-x64
windows-x64
linux-x64
```

宿主只允许安装 `platforms` 包含当前平台的包。

### 1.3 包限制

- ZIP 最大 128 MiB；解压后总大小最大 512 MiB，文件数最多 4096。
- `extension.json` 最大 1 MiB；单个面板 HTML 最大 4 MiB。
- 拒绝绝对路径、空路径、`..`、符号链接和重复路径。
- 解压后逐文件核对 `checksums`，并确认没有缺失或多余文件。
- 包内可以携带任意资源、二进制和模型文件，由扩展自己的 runtime 管理。宿主不再识别或解包 `component.zip`。
- HTML 面板必须自包含（脚本、样式、图片通过 CLI 打包内联）。v1 不加载包内独立 JS/CSS 资源。

### 1.4 安装布局

```text
<extensions-root>/
  <id>/
    current.json
    <version>/
    data/
    logs/
    storage.json
```

- 同一扩展保留至少一个上一版本目录，用于显式回滚。
- `data/` 跨版本保留；卸载时删除。
- 每个扩展只能读写自己的 `data/`、`logs/`、`storage.json`；包目录视为只读。

## 2. 扩展运行时

### 2.1 进程模型

有 `runtime` 的扩展由引擎启动独立 Python 子进程：

- 开发/源码运行时：使用引擎当前 Python 解释器加载扩展入口。
- 安装包运行时：使用打包引擎 sidecar 的扩展宿主模式，不额外分发一套 Python。
- 每个扩展一个进程；插件崩溃不拖垮宿主。进程隔离用于故障隔离，不作为恶意代码的 OS 安全沙箱。
- 宿主通过 stdin/stdout 的 JSON-RPC 2.0 通信，每行一个 JSON 对象；stdout 只能输出协议数据，日志写 stderr，由宿主写入 `logs/`。
- 宿主在 `package_dir` 中加载入口；环境变量提供 `GAMEPILOT_EXTENSION_ID`、`GAMEPILOT_EXTENSION_VERSION`、`GAMEPILOT_PACKAGE_DIR`、`GAMEPILOT_DATA_DIR`、`GAMEPILOT_LOG_DIR`、`GAMEPILOT_HOST_VERSION`、`PYTHONUNBUFFERED=1`。
- 普通消息上限 16 MiB；单个 host API 请求参数上限 1 MiB。超限返回 `MessageTooLarge`。

### 2.2 生命周期

- 激活触发：
  - 声明了 `onStartup` 且启用的扩展，在宿主引擎启动后激活；
  - 打开该扩展的面板、执行其命令或调用其 runtime RPC 时惰性激活。
- 宿主向扩展发送以下请求：

| 方法 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `lifecycle/activate` | `{context}` | `{}` | 进程启动后调用一次 |
| `lifecycle/deactivate` | `{}` | `{}` | 禁用/更新/回滚/卸载/退出前调用，最多等待 5 秒 |
| `command/execute` | `{command, args, context}` | 任意 JSON | 执行清单声明的命令 |
| `rpc/call` | `{method, params, context}` | 任意 JSON | 执行扩展自定义方法 |

- 宿主向扩展发送的通知：`lifecycle/context`（当前设备变化）、`$/cancelRequest`（取消请求）。
- 扩展向宿主发送的请求：`host/call`（调用第 3 节宿主 API）。
- 扩展向宿主发送的通知：`panel/event`（向已打开面板推送事件）。
- 激活超时 15 秒；host API 调用和命令默认超时 60 秒；扩展 RPC 默认 60 秒，调用方最多可请求 600 秒。
- 每个扩展最多 4 个并发 host API 调用，超限返回 `Busy`。
- 进程意外退出时，在途请求以 `ProcessExited` 失败；下一次操作重新启动进程。
- 更新、回滚、禁用、卸载前先停止旧进程；`deactivate` 失败或超时后仍强制终止进程。

`context` 结构：

```json
{
  "device": { "id": "V1941A", "name": "V1941A", "platform": "android" }
}
```

没有连接设备时 `device` 为 `null`。设备相关 host API 必须使用 `deviceId`，并且必须等于当前 `context.device.id`。

### 2.3 JSON-RPC 错误

| code | 名称 | 含义 |
|---:|---|---|
| -32601 | MethodNotFound | 未注册的 runtime 方法或宿主 API |
| -32602 | InvalidParams | 参数形状、范围或类型错误 |
| -32603 | InternalError | 扩展内部异常 |
| -32001 | PermissionDenied | 未声明对应权限 |
| -32002 | NotActive | 扩展未激活或进程已停止 |
| -32003 | Timeout | 请求超时 |
| -32004 | Cancelled | 请求已取消 |
| -32005 | MessageTooLarge | 消息超过上限 |
| -32006 | Busy | 并发 host API 调用超过限制 |

错误对象为 `{code, message}`，`message` 不包含堆栈；堆栈写 stderr/日志。取消是协作式的：扩展 SDK 收到 `$/cancelRequest` 后置位 `ctx.cancelled`，处理函数应尽快返回；宿主保证最终返回 `Cancelled`。

### 2.4 Python SDK

SDK 模块名固定为 `gamepilot_extension`，随引擎和扩展开发 CLI 提供同一份实现：

```python
from gamepilot_extension import Extension

ext = Extension()


@ext.command("refresh")
def refresh(ctx):
    devices = ctx.call("devices.list", {})
    return {"count": len(devices["devices"])}


@ext.rpc("analyze")
def analyze(ctx, params):
    frame = ctx.call("vision.capture", {"deviceId": ctx.context["device"]["id"]})
    return {"width": frame["width"]}


@ext.on_activate
def activate(ctx):
    pass


@ext.on_deactivate
def deactivate(ctx):
    pass


if __name__ == "__main__":
    ext.run()
```

SDK 契约：

- `Extension()` 创建扩展定义。
- `@ext.command(id)`、`@ext.rpc(method)` 注册处理函数；签名固定为 `(ctx, params)`，command 的 `params` 为 `{args, context}` 中的 `args`。
- `@ext.on_activate` / `@ext.on_deactivate` 注册生命周期处理函数，签名固定为 `(ctx)`，可为同步函数。
- `ext.run()` 启动 stdin/stdout 循环，只能调用一次。
- `ctx.id`、`ctx.version`、`ctx.package_dir`、`ctx.data_dir`、`ctx.log_dir` 为只读属性。
- `ctx.context` 是当前上下文；`ctx.cancelled` 是当前请求的取消事件。
- `ctx.call(method, params)` 调用第 3 节宿主 API，返回 JSON 值或抛出 `GamePilotError`。
- `ctx.emit(event, payload)` 向宿主发送 `panel/event` 通知。
- 扩展自定义 RPC 方法名不能以 `lifecycle.`、`command.`、`host.` 开头，也不能为空。
- 扩展在命令/RPC 处理函数外打印到 stdout 是协议错误。

## 3. 宿主 API v1

宿主 API 是唯一的跨进程和 Web 面板能力入口：

- 扩展 runtime 通过 `ctx.call(method, params)` 调用。
- 面板通过 `window.gamepilot.api.call(method, params)` 调用。
- 宿主在调用前检查扩展清单中的权限；不信任扩展自查。
- 参数和返回值都是纯 JSON；请求参数最多 1 MiB。
- 面板和 runtime 使用同一套方法、权限和错误码。
- 宿主只暴露设备、视觉、存储能力；性能采集、游戏专用棋盘识别、模型组件运行由扩展自己实现。

### 3.1 权限

| 权限 | 允许的方法 |
|---|---|
| `storage` | `storage.get`、`storage.set` |
| `device.read` | `devices.list` |
| `device.input` | `device.tap`、`device.swipe`、`device.press`、`device.text` |
| `device.app` | `device.launch`、`device.stop` |
| `vision.read` | `vision.capture`、`vision.detect`、`vision.matchTemplates`、`vision.detectClassify`、`vision.classify` |

未列出的权限名拒绝安装。方法所需权限不在清单中时，调用一律返回 `PermissionDenied`。

### 3.2 设备

| 方法 | 权限 | 参数 | 返回 |
|---|---|---|---|
| `devices.list` | `device.read` | `{}` | `{devices: [{id, name, platform}]}` |
| `device.tap` | `device.input` | `{deviceId, x, y}` | `{}` |
| `device.swipe` | `device.input` | `{deviceId, x1, y1, x2, y2, durationMs?}` | `{}` |
| `device.press` | `device.input` | `{deviceId, key}` | `{}` |
| `device.text` | `device.input` | `{deviceId, text}` | `{}` |
| `device.launch` | `device.app` | `{deviceId, appId}` | `{}` |
| `device.stop` | `device.app` | `{deviceId, appId}` | `{}` |

- 坐标 `x/y/x1/y1/x2/y2` 归一化到 `[0, 1]`；`durationMs` 为 1–60000，省略时为 300 毫秒。
- `key` 使用宿主 `SUPPORTED_KEYS` 中的合法键名；非法键返回 `InvalidParams`。
- `text` 最大 4096 字符，拒绝非字符串。
- 所有设备方法要求当前上下文中的设备与 `deviceId` 一致；切换设备后旧调用返回 `InvalidParams`（设备不匹配）。
- 设备输入遵循宿主输入节流；并发调用按宿主顺序执行。

### 3.3 视觉

视觉方法使用宿主当前工作区配置的通用视觉模型，不包含象棋、五子棋、围棋、斗地主等游戏专用入口。游戏规则识别由扩展 runtime 自己处理。

| 方法 | 权限 | 参数 | 返回 |
|---|---|---|---|
| `vision.capture` | `vision.read` | `{deviceId}` | `{frameId, width, height, image}` |
| `vision.detect` | `vision.read` | `{deviceId, modelId, regions, confidence?}` | `{frameId, width, height, image, detections}` |
| `vision.matchTemplates` | `vision.read` | `{deviceId, regions, templates, confidence?, frameId?}` | `{frameId, width, height, image, detections, ambiguous}` |
| `vision.detectClassify` | `vision.read` | `{deviceId, locatorModel, classifierModel, regions?, locatorConfidence?, iou?, imgsz?, minConfidence?, minMargin?, pad?, cropTop?, clockRegions?, frameId?}` | `{frameId, width, height, image, detections, ambiguous, rejected, located, timings, turnClock}` |
| `vision.classify` | `vision.read` | `{deviceId, classifierModel, boxes, minConfidence?, minMargin?, pad?, cropTop?, frameId?}` | `{frameId, width, height, image, detections, ambiguous, rejected, timings}` |

- `image` 为 base64 图片，单帧编码后不超过 4 MiB；宿主 API 返回字段统一为 `image`，不暴露内部 `imageBase64` 名称。
- `regions` 为 1–5 个区域：`{id, x, y, width, height}`，`id` 属于 `hand/self/up/down/bottom`，坐标归一化到 `[0, 1]`；`templates` 为 1–64 个模板；`boxes` 为 1–256 个整帧像素框。完整字段和枚举以 `schemas/extension-api-v1.json` 为准。
- `frameId` 可选，必须属于当前设备的最近画面；设备切换后旧帧失效并返回 `InvalidParams`。`vision.capture` 返回新帧的 `frameId`。
- 视觉模型未注册/未配置时返回 `NotAvailable`（-32007）；服务或模型正忙返回 `Busy`（-32006）。
- 游戏专用识别（象棋、五子棋、围棋、斗地主）不属于宿主 API，由扩展 runtime 自行实现。

### 3.4 存储

| 方法 | 权限 | 参数 | 返回 |
|---|---|---|---|
| `storage.get` | `storage` | `{key}` | `{value}`；不存在时 `value` 为 `null` |
| `storage.set` | `storage` | `{key, value}` | `{}` |

- `key` 最多 128 字符，只允许 `[A-Za-z0-9._-]`。
- `value` 为 JSON 值，序列化后最多 1 MiB。
- 存储按扩展隔离，写入 `storage.json`；面板和 runtime 读写同一份存储。

## 4. Web 面板契约

面板是扩展 ZIP 中的自包含 HTML，由宿主以 iframe 加载。v1 只支持这一种面板实现。

- iframe：`sandbox="allow-scripts"`，不授予同源权限。
- CSP：禁止网络（`connect-src 'none'`）、表单、外部脚本；允许内联脚本和样式、`data:` 图片。
- 面板不能访问 Tauri、Node、父页面 DOM；只能使用注入的 `window.gamepilot`。
- 宿主在面板打开前激活对应扩展 runtime（若存在）；没有 runtime 的纯 UI 扩展也可以使用宿主 API。
- 面板关闭不会自动停用 runtime；禁用、更新、回滚、卸载或宿主退出时停止进程。

### 4.1 全局对象

```js
window.gamepilot = {
  extension: { id: "example.plugin", version: "1.0.0" },
  context: { device: null },
  api: {
    call(method, params) // Promise<any>，调用宿主 API
  },
  runtime: {
    call(method, params, options) // Promise<any>；options: {signal, timeoutMs}
  },
  events: {
    on(event, listener) // 返回取消订阅函数
  }
}
```

- `window.gamepilot.context` 是只读快照，变化时通过 `events.on("contextChanged", listener)` 推送。
- `runtime.call` 需要扩展有 runtime；方法名由扩展通过 SDK 注册。`options.signal` 为 `AbortSignal`，触发时宿主向扩展发送 `$/cancelRequest`，Promise 以 `Cancelled` 拒绝；`options.timeoutMs` 为 100–600000，默认 60000。
- `events.on("runtimeEvent", listener)` 接收扩展 `ctx.emit(event, payload)` 推送的 `{event, payload}`。
- 旧的 `window.gamepilot.vision.*`、`perf.*`、`call` 顶层方法已删除；不提供别名。
- 面板内部通信使用宿主私有 postMessage 协议，不属于公开契约。

### 4.2 宿主到面板数据

宿主通过 `extension.panel` RPC 返回：

```json
{
  "extension": { "id": "example.plugin", "name": "Example", "version": "1.0.0" },
  "panel": { "id": "main", "title": "Example" },
  "html": "<!doctype html>...",
  "permissions": ["storage"],
  "context": { "device": null }
}
```

HTML 由宿主读取并注入 `window.gamepilot` 初始化脚本；扩展不自行注入桥接代码。

## 5. 宿主内部接口

引擎 RPC 方法改为以下名称，并移除旧的 `extension.call` 及其固定方法路由：

| 方法 | 参数 | 说明 |
|---|---|---|
| `extension.list` | `{}` | 返回已安装扩展、清单贡献、runtime 状态、previousVersion |
| `extension.install` | `{path}` | 安装本地 ZIP |
| `extension.registry` | `{}` | 返回当前平台可用仓库条目 |
| `extension.registry.install` | `{id}` | 下载并安装仓库包 |
| `extension.remove` | `{id}` | 卸载先停进程 |
| `extension.enable` | `{id, enabled}` | 启停；启用前检查 engines |
| `extension.rollback` | `{id}` | 回滚到 previousVersion，先停进程 |
| `extension.panel` | `{id, panel}` | 激活并返回 4.2 的 payload |
| `extension.api` | `{id, method, params}` | Web 面板调用宿主 API；权限、参数在宿主校验 |
| `extension.invoke` | `{id, method, params, timeoutMs?}` | Web 面板调用扩展 runtime RPC |
| `extension.command` | `{id, command, args?}` | 执行清单声明的命令 |
| `extension.cancel` | `{id, requestId}` | 取消 `extension.invoke` 的在途调用 |

RPC 层只做参数/锁/转发；权限、生命周期、超时和进程管理在扩展核心模块内实现。

目录与模块职责：

- `core/extensions/archive.py`：清单解析/校验、ZIP 限制、checksums、验签。
- `core/extensions/manager.py`：安装、更新、回滚、启停、调用锁、版本与数据目录。
- `core/extensions/host.py`：runtime 进程、JSON-RPC 会话、生命周期、取消、超时。
- `core/extensions/api.py`：宿主 API 方法表、权限检查、设备上下文、参数校验。
- `core/extensions/sdk.py` 或 `sdk/python/gamepilot_extension.py`：Python SDK，与扩展宿主共用同一契约。
- `rpc/extensions.py`：RPC handler。
- 前端：`features/extensions/ExtensionPanel.tsx`（新 iframe 桥）、`extensions-api.ts`（统一 API 调用）、`ExtensionManagerPane.tsx`（面板/命令/管理操作）；删除 `NativeExtensionPanel.tsx`、`host-extension-sdk.ts` 和五个官方面板目录的旧实现。

## 6. CLI 与 SDK 契约

扩展仓库 `/Users/mini/Downloads/gamepilot-extensions` 的 CLI：

- `create <dir> --id <id> --name <name>`：生成 v1 清单、`backend.py`、自包含面板和 README。
- `validate <dir>`：校验清单、文件、checksums、签名、API 权限；拒绝旧 schema 字段。
- `pack <dir>`：构建 ZIP，生成 registry 条目；校验 HTML 自包含。
- `sign <dir>` / `keygen`：保持现有 Ed25519 流程。
- `publish <dir> --tag <tag> --registry registry/index.json`：保留 GitHub Release + registry 合并，条目只接受 v1 清单信息。
- `dev <dir>`：启动本地开发仓库或开发宿主；至少能加载未打包目录、输出宿主日志并支持重启。
- `test <dir>`：在模拟宿主下执行扩展的 Python 单元测试；提供 `gamepilot_extension.testing` 模拟宿主和设备 API。
- SDK 同时提供 Python 包（`gamepilot_extension`）和 Web 面板类型定义（`@gamepilot/plugin-sdk` 的 v1 类型）。

扩展仓库的 `schemas/extension.schema.json`、`scripts/validate_registry.py`、CI 同步到 v1，不允许旧 schema 通过 CI。

## 7. 实施阶段与验收

每项必须先完成测试、跑对应检查，再进入下一项。勾选项在实现并验证后更新。

- [x] **阶段 0：契约文档**
  - 完成本文；删除旧 published 契约文档中的旧 API 描述。
  - 验收：文档、manifest v1 规则、API/权限、运行时协议、阶段清单齐全；仓库文档链接指向本文。
- [x] **阶段 1：manifest v1 与包安装直接替换**
  - 改 `archive.py`/`manager.py`、签名/兼容校验、安装元数据与旧包删除策略；不接受旧 `schemaVersion`。
  - 验收：新 manifest v1 合法/非法用例、checksums、签名、ZIP 限制、平台/engines 校验、回滚测试全部通过；无旧 schema 解析分支残留。
- [x] **阶段 2：宿主能力网关与 Host API v1**
  - 实现统一方法表、权限表、设备上下文、设备输入补齐、通用视觉与存储；移除 `model.infer`/`perf.*`/游戏专用视觉的公共路由。
  - 验收：每个方法有权限/参数/设备不匹配/超时/限制测试；旧 API 路由消失。
- [ ] **阶段 3：Python Extension Host**
  - 进程启动、JSON-RPC、生命周期、命令、自定义 RPC、host.call、事件、取消、重启、日志、sidecar `--extension-host` 模式、SDK。
  - 验收：fixture 扩展完成安装→激活→命令→RPC→host API→取消→禁用→崩溃重启→卸载全链路测试；不依赖真机。
- [ ] **阶段 4：宿主 RPC 与前端面板改造**
  - 新 RPC、iframe 桥、`window.gamepilot`、管理面板命令入口；删除 `NativeExtensionPanel`/旧五项 host 面板/旧 SDK 桥接。
  - 验收：前端 typecheck、vitest；真实 GUI 用临时 fixture 插件打开面板并调用 API/命令/RPC；旧面板入口不存在。
- [ ] **阶段 5：官方插件逐个迁移并发布**
  - 次序：Hello → PerfDeck → Pikafish → Gomoku → Go → DouZero。每个插件：
    - 改成 v1 manifest + 自包含 Web 面板 + 自身 Python runtime（需要时打包本插件资产）；
    - 自己管理性能采集/模型/棋盘识别，不依赖旧 host 插件组件；
    - 更新 CLI/构建脚本和测试，真实安装、打开面板、执行核心操作验证；
    - 通过 CLI 发布新 Release 并更新 registry。
  - 验收：每个插件安装/打开/核心功能/卸载/更新测试通过；宿主内无该插件专用代码和固定面板。
- [ ] **阶段 6：契约测试与发布治理**
  - 黄金第三方插件、契约测试、schema 文件产物、CLI 测试、扩展仓库 CI、registry 校验、文档和迁移说明。
  - 验收：只依赖公开 SDK/文档的新插件可完整走通创建→测试→签名→打包→发布→安装→更新→回滚；CI 全绿。

## 8. 非目标

v1 不做以下能力域，也不在第一阶段为它们增加宿主 API：Game Inspection、UI Tree、内存读取、网络抓包/模拟、性能分析专用宿主服务、游戏规则引擎、插件评分/市场。它们未来作为某个扩展自己的 runtime 功能实现，或通过新的 `apiVersion` 扩展公共 API。

## 9. 信任与边界

- 第三方 Python runtime 与宿主同用户运行，不是 OS 级安全沙箱；宿主 API 权限、设备上下文和参数校验是强制边界。
- Web 面板的 CSP 禁止网络访问；runtime 可以自行访问文件系统、进程和网络，安装前应确认扩展来源。
- 发布者签名是可选的来源完整性校验，不是证书机构或身份认证。
- 扩展包不放入宿主仓库 git；Release 资产是分发源；registry 只接受 HTTPS 的 GitHub 域名并校验 SHA-256。
