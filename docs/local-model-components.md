# 本地量化模型组件

GamePilot 的 `inference` 节点已改成本地模型组件，旧 HTTP URL 节点拒绝执行。
主程序不打包模型、Python 推理环境、ONNX Runtime、PyTorch 或 DouZero；它负责安装组件、管理进程与工作流变量。

## 安装与使用

用户安装入口已统一为设置 → 扩展。扩展可自带界面与模型组件，详见 [工具扩展](./tool-extensions.md)。
旧「本地模型」设置安装页已移除，避免两套重复安装入口。
安装完成后，工作流仍可添加「本地模型」并选择已安装组件，输入JSON、文本结果变量与超时。
执行时自动启动本地进程，不用启动服务或配置端口。

组件默认位于用户配置目录 `components/models/<id>/<version>`，不位于项目源码或安装包中。

## 平台

组件 manifest 的 `platform`/`arch` 必须与宿主一致，否则安装阶段直接报「该模型组件仅支持 …，当前系统为 …」，
不会等到启动进程才失败。

| platform / arch | 组件内 Python | 说明 |
| --- | --- | --- |
| `win32` / `x86_64` | `runtime/python.exe` + DLL | Windows 精简运行时 |
| `darwin` / `arm64` | `runtime/bin/python3` + dylibs | macOS Apple Silicon，python-build-standalone |

macOS 解压时引擎会恢复解释器和 Mach-O 引擎的可执行位（ZIP 不保留 POSIX 权限）。
当前产物：Pikafish、Rapfi（五子棋）有 macOS arm64 组件；DouZero、KataGo 仍只有 Windows x86_64。

安装时校验平台、结构、路径、文件大小、SHA256，并在临时目录完成后原子切换当前版本。
组件是可执行代码，checksums 仅保证归档完整性，不证明发布者身份。只安装可信来源。
第一版支持本地 ZIP 安装，没有在线商店、签名发布或自动更新。

## 运行与协议

引擎通过后台线程和受管子进程 stdin/stdout NDJSON 通信，不使用 HTTP、端口或网络服务。
同一组件进程可复用，同一时刻串行处理请求。主进程不导入模型运行库。
请求 `{id,model,input}`，响应 `{id,result}` 或 `{id,error}`；stdout 仅含协议行，日志进入 stderr。
请求与响应最大1MiB，超时100–60000ms；暂停、停止、重启取消在途调用，终止对应进程，丢弃旧结果。
组件崩溃或超时不会自动重放请求；工作流显式重试策略仍有效。

节点参数：

```json
{
  "component": "douzero-int8",
  "input": "{}",
  "output": "inference_result",
  "timeout_ms": 10000
}
```

输入中的 `{"$var":"变量名"}` 与 `{"$score":"识别器名"}` 递归解析。
完整模型响应保存为JSON文本变量；目前不提供JSON路径拆分或自动点击转换。

## DouZero 组件

组件包包含独立Python解释器、隔离运行环境、INT8模型、牌局编码与合法动作适配。
当前产物适用 Windows x86-64，ZIP约44.3MB，安装后128,167,135字节（约122.2MiB）；解压后独立运行，不依赖开发环境或系统Python。
不包含Torch、RLCard或HTTP服务。

输入只提供自己的当前手牌、原始地主底牌和完整公开历史，不发送对手真实手牌。
完整历史从地主首手开始，包括所有「不出」（空数组）；当前角色必须与历史对应回合一致。
整数牌编码：3–14为3–A，17=2、20=小王、30=大王。原始评分不是胜率。

这仍不是完整斗地主自动化：扑克牌YOLO模型、画面布局适配、跨帧去重、牌局状态维护、选牌与出牌确认仍需实现。
ONNX统一的是计算图，并不统一不同游戏的输入编码或合法动作逻辑；这些适配随组件安装。

## 开发端到端自检

在engine目录执行（首次可指定可信ZIP安装）：

```powershell
uv run python tools/check_local_model.py --install S:/game/douzero-test/dist/douzero-int8-1.0.0-win32-x86_64.zip --request S:/game/douzero-test/examples/douzero-opening.json
```

后续省略 `--install`。脚本使用真实FlowEngine和已安装组件，结果写入decision文本变量；使用合成控制器，不点击真实设备，结束时回收进程。
