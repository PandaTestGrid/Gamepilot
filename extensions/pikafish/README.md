# 中国象棋辅助

新扩展平台的 WebView 插件（manifest v2，独立 Python 运行时 + 打包的 React UI）。
UI 源码在 `apps/desktop/src/features/pikafish-extension`，入口为 `apps/desktop/src/extension-ui/pikafish.tsx`。

- 重建 UI：`node apps/desktop/scripts/build-extension-ui.mjs pikafish`
- 打包：`python scripts/pack_extension.py extensions/pikafish`
- 产物：`extensions/pikafish/dist/pikafish-2.0.0.zip`
- 首次调用模型推理时插件 runtime 会自动把包内 `component.zip` 安装为本地模型组件。
