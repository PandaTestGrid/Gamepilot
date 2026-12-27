# PerfDeck 性能测试

新扩展平台 WebView 插件（manifest v2，独立 Python runtime + 模型组件 `perfdeck-collector`）。
UI 源码：`apps/desktop/src/features/perfdeck-extension`，入口：`apps/desktop/src/extension-ui/perfdeck.tsx`。

- 重建 UI：`node apps/desktop/scripts/build-extension-ui.mjs perfdeck`
- 打包：`python scripts/pack_extension.py extensions/perfdeck`
