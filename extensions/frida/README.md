# Frida 调试器

独立插件，把 Frida 的 JS 脚本、Hook、内存读写能力接入 GamePilot。

- Windows：跟随当前画面选中的本机窗口进程，直接 attach
- Android：跟随当前画面设备的当前前台应用；要求设备已 root 且已运行 `frida-server`，插件通过 `adb forward` 连接 27042 端口
- iOS：GamePilot 目前没有 iOS 设备链路，因此暂不提供

带反作弊/受保护的游戏进程（例如使用 ACE 等）通常会拒绝加载 frida-agent，这不是插件能绕过的；只能在没有反作弊保护的测试进程或允许调试的环境中使用。

后端使用随包附带的 `frida` Python 包（`libs/frida`，版本 17.32.1，许可见 `FRIDA-LICENSE`）。

- 重建 UI：`node apps/desktop/scripts/build-extension-ui.mjs frida`
- 打包：`python scripts/pack_extension.py extensions/frida`
- 产物：`extensions/frida/dist/frida-1.0.0.zip`

Android 没有 root 时需要把 `frida-gadget` 嵌入并重打包目标应用，当前版本未自动做 APK 重打包。
