# 内存修改器

Windows 本机进程内存插件：读取/写入数值与字节、扫描内存、过滤结果、AOB 特征码、指针链扫描、地址表冻结与脚本。

后端使用随包附带的 `pymem`（`libs/pymem`），不依赖宿主安装。

- 重建 UI：`node apps/desktop/scripts/build-extension-ui.mjs memory`
- 打包：`python scripts/pack_extension.py extensions/memory`
- 产物：`extensions/memory/dist/memory-1.0.0.zip`

后端 RPC（WebView 通过 `extension.invoke` 的 `invoke` 方法转发）：

- `process.list` / `process.attach` / `process.detach` / `process.info`
- `memory.read` / `memory.write`
- `scan.first` / `scan.next` / `scan.reset`
- `aob.scan`
- `pointer.scan`
- `table.load` / `table.save`
- `freeze.set`
- `script.run`

## 内存 AI（插件自带）

「AI 助手」页签独立配置 OpenAI 兼容的 Base URL / API Key / 模型，配置保存在插件数据目录的 `ai.json`，不读取、不调用平台 AI。后端通过 `/chat/completions` 做工具调用循环，只能使用本插件声明的内存工具（跟随画面进程、读写、扫描、未知值快照、指针链、特征码、冻结），不接触平台 AI 会话。
