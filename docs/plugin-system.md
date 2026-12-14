# 插件系统（Web 插件 v1）

GamePilot 的扩展分为两类：

- **内置 host 视图**：编译在宿主里的 React 面板，例如 DouZero、Pikafish、PerfDeck。它们只用于官方内置扩展。
- **Web 插件**：ZIP 安装，HTML/JS 运行在沙箱 iframe，只能通过 `window.gamepilot` 访问宿主能力。第三方插件走这条路。

## 包结构

```text
my-plugin/
  extension.json
  ui/index.html
  ...其他静态文件
```

`extension.json` 使用 schema v2：

```json
{
  "schemaVersion": 2,
  "id": "example.hello",
  "name": "Hello",
  "version": "1.0.0",
  "apiVersion": 1,
  "engines": { "gamepilot": ">=0.1.2" },
  "platforms": ["macos-arm64", "windows-x64"],
  "publisher": "Example",
  "permissions": ["storage"],
  "panels": [{
    "id": "main",
    "title": "Hello",
    "renderer": "web",
    "entry": "ui/index.html",
    "location": "center"
  }],
  "commands": [{ "id": "open", "title": "Hello", "panel": "main" }],
  "checksums": {
    "ui/index.html": "<sha256>"
  }
}
```

`checksums` 必须覆盖除 `extension.json` 外的全部文件。宿主会校验大小、SHA-256、HTML 入口和权限；缺一项就拒绝安装。

## 运行时和权限

Web 面板被注入一个无同源权限的 iframe：

- CSP 禁止网络、表单、外部脚本
- 不暴露 Tauri、Node、父页面 DOM
- 只通过 `postMessage` 调用白名单方法
- 参数必须是纯 JSON，最大 1 MiB，单次超时 60 秒
- 后端再次检查权限，不能只信前端

可用权限：

```text
storage          storage.get / storage.set
vision.read      vision.*
device.input     device.tap
model.infer      model.infer
perf.read        perf.* 读取
perf.control     perf.start / stop / cancel / export
```

设备相关方法必须传当前设备 ID；切换设备会作废在途调用。

## 安装来源

扩展页面支持：

1. 选择本地 ZIP
2. 拖入 ZIP
3. 从官方仓库安装

官方仓库：

```text
https://github.com/PandaTestGrid/gamepilot-extensions
```

宿主只读取：

```text
registry/index.json
```

索引条目包含 `download`、`sha256`、`size`、`platforms`、`permissions`。同一版本有多个平台包时，使用 `assets` 列出每个平台的 `{platform, download, sha256, size}`，其平台集合必须与 `platforms` 一致；宿主按当前平台选择对应资产，缺省时继续使用顶层单包字段。宿主只允许 HTTPS 的 GitHub 域名，下载后核对 SHA-256，再交给安装器。

## 开发和打包

扩展仓库提供：

```bash
node packages/cli/bin/gamepilot-plugin.mjs create ./my-plugin \
  --id example.hello --name "Hello"
node packages/cli/bin/gamepilot-plugin.mjs pack ./my-plugin
```

产物是 `dist/<id>-<version>.zip` 和对应的索引条目 JSON。把 ZIP 上传到 GitHub Release，再把条目合并到 `registry/index.json`。

SDK 类型包：`packages/sdk`（`@gamepilot/plugin-sdk`）。

## 当前边界

- Web 插件运行在宿主 WebView 的 iframe 中，不是独立进程；插件崩溃不应拖垮宿主，但不能提供 OS 级隔离。
- `engines.gamepilot` 使用语义化版本约束（如 `>=0.1.2`、`^0.1.0`、`~0.1.0`、`>=0.1.0 <0.2.0`、`||`）；不兼容的包会在安装前被拒绝，已安装的插件在不兼容宿主上也不能重新启用。
- 已支持扩展回滚：安装新版本时记住上一版本，扩展面板的管理菜单可回滚；官方索引、HTTPS 和包 SHA-256 仍是当前信任链的基础。
- manifest 可选 `signature` 字段（`ed25519:<SPKI DER base64url>:<signature base64url>`，签名内容为去掉 `signature` 后递归排序的 JSON）。带签名的包在精确解包时验签，篡改或格式错误直接拒绝；未签名包仍可本地安装（发布者签名不是 CA/身份认证，自动更新和插件评分/市场尚未实现）。
- 扩展包不进入主仓库 git，Release 资产才是分发源。
