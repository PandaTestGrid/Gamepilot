# 工具扩展

扩展系统的完整契约（manifest v2、独立扩展进程、Python SDK、宿主能力、声明式 UI、信任边界）见 [plugin-system.md](plugin-system.md)。

- 扩展是独立进程（`python` 或 `executable`），不是 iframe 页面。
- 通过 `ctx.engine(method, params)`（`engine.call`）可以调用引擎全部 RPC，设备连接、输入、识别器、工作流、训练、导航等能力不再受固定权限白名单限制。
- 扩展进程拥有当前用户权限，可自由使用文件、网络、进程和系统 API；安装前需确认来源可信。
- UI 由宿主渲染 `view/render` 返回的 JSON UI 树（`stack/row/text/button/form/divider/list/image`）；动作走 `view/action`。
- 示例扩展：`extensions/hello/`；打包：`python scripts/pack_extension.py extensions/hello`。
- 官方扩展（斗地主 / 中国象棋 / 五子棋 / 围棋 / PerfDeck）已迁移为 WebView 视图插件：源码在 `extensions/<id>/`，产物为 `dist/<id>-2.0.0.zip`；UI 源码在 `apps/desktop/src/features/<id>-extension/` 与 `apps/desktop/src/extension-ui/`。
- 旧 manifest（`schemaVersion`、`permissions`、`panels`、嵌 HTML iframe 或宿主固定面板）已不再接受。
