# 工作流「应用」模块

## 存储 / 前端契约

单一模块 `type: "app"`，名称「应用」，作用于本次运行的当前设备。

```json
{
  "id": "app-1",
  "type": "app",
  "params": {
    "operation": "launch",
    "identifier": "com.example.game"
  }
}
```

- `operation`：必填，严格接受 `launch`（启动）、`stop`（停止）、`restart`（重启）。不自动补默认值，不接受中文或大小写变体。
- `identifier`：必填字符串，Android 包名 / iOS Bundle ID。至少两个非空点分段，仅 ASCII 字母、数字、`_`、`-`，最多 255 UTF-8 字节；无首尾空白、通配符、scrcpy 前缀、Activity 路径或 shell 片段。Android 额外要求每段以字母 / `_` 开头，后接字母、数字 / `_`，不接受 `-`。
- 原始动作（单步调试 / legacy 图动作）为 `{ "type": "app", "operation": "launch", "identifier": "com.example.game" }`。
- 不增加平台、设备选择器或 `deviceId` 参数；不支持变量表达式作为应用标识符。
- 保存 / 加载时检查 operation / identifier，草稿模式亦检查；运行时再次检查。
- 支持既有动作前后延迟、错误策略、输入事务、事件与证据机制。一次 restart 作为一次动作计数。

前端目录应仅增加一个「应用」动作模块，用 operation 三选一，以及 identifier 输入框（包名 / Bundle ID）。后端类型目录为 `ACTION_TYPES` / `ACTION_LABELS`、`STEP_KINDS` / `ACTION_KINDS`。不新增 RPC 方法。

## 平台能力

| 平台 | 启动 | 停止 | 重启 |
| --- | --- | --- | --- |
| Android | 当前已连接 scrcpy server 的 `start_application`，由 server 选择其当前显示屏 | 当前设备 serial 的 `adb shell am force-stop` | 停止成功后启动 |
| iOS | 明确不支持 | 明确不支持 | 明确不支持 |
| 其它控制器 | 默认明确不支持 | 默认明确不支持 | 默认明确不支持 |

Android 不重新连接设备、不猜测 display、不用 adb `am start` / monkey 启动。启动返回只代表 scrcpy 控制请求已发送，不代表应用启动完成；需要确认画面时接既有等待界面模块。停止是包级操作，可能影响同包在其它显示屏的实例，不清除数据、不卸载应用。停止命令有 15 秒超时，非零返回码或错误输出不会当作成功。重启的停止阶段失败或收到取消信号后不再发送启动请求。

iOS 当前 `IosController` 使用 pymobiledevice3 DVT 截图、HID / Mux 输入，不使用 WDA，现有端口没有应用 launch / terminate。引擎保留统一模块的 Bundle ID 字段，但执行返回明确的「当前驱动未实现应用生命周期控制」错误，不使用 home 键模拟停止、不伪造成功、不为此引入新的 WDA / 设备连接方式。

## 验证边界

`engine/tests/flow/test_app_action.py` 使用 fake / Mock，覆盖动作契约、保存校验、shell 注入拒绝、当前 scrcpy 与 serial、停止错误、重启顺序和取消、iOS 不支持、两执行器与流程错误上报。测试不向真实设备发送应用命令。
