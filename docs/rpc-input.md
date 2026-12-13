# Android 实时手动输入 RPC

`device.input` 是向后兼容新增方法，协议版本仍为 2。所有事件只经 Android scrcpy 控制通道；不调用 ADB input，不回退到旧 `text`/`press`/`click`。其他平台、未就绪或断开的 scrcpy 通道均明确报错。

## 请求与响应

```json
{"jsonrpc":"2.0","id":1,"method":"device.input","params":{
  "deviceId":"android:DEVICE",
  "owner":"manual:550e8400-e29b-41d4-a716-446655440000",
  "event":{"type":"touch","phase":"down","pointerId":0,"x":0.5,"y":0.5}
}}
```

成功结果恰为 `{"ok":true}`。参数、生命周期及控制通道失败均返回 JSON-RPC `error`，不会伪造成功；沿用现有 RpcServer 错误信封（handler 异常 code `-32603`，message 带异常类型和原因）。成功表示控制通道写入完成，不代表 Android 已执行或应用已消费事件。

`params` 只能包含 `deviceId`、`owner`、`event` 三个必填字段：

- `deviceId`：当前已连接设备的非空字符串 identity，不允许首尾空白；不做字符串强制转换。
- `owner`：前端 runtime 专属 `manual:<UUID>`，UUID 必须为小写 `8-4-4-4-12` 十六进制标准形式。runtime 新建一次，生命周期内稳定；不允许使用工作流/scheduler owner。owner 是隔离标识，不是认证凭据，拥有同一 RPC 通道的调用方可以提交该标识。
- `event`：下表的对象，不允许缺失字段或未知字段。

| type | 必填字段（除 type） | 可选字段 |
| --- | --- | --- |
| `touch` | `phase: "down"\|"move"\|"up"`, `pointerId: int`, `x: number`, `y: number` | 无 |
| `key` | `phase: "down"\|"up"`, `keycode: int` | `repeat: int = 0`, `metastate: int = 0` |
| `scroll` | `x: number`, `y: number`, `hscroll: number`, `vscroll: number` | `buttons: int = 0` |
| `text` | `text: string` | 无 |
| `release` | 无 | 无 |

### 数值及事件语义

- 坐标为归一化 `[0,1]` 有限数，不允许 NaN/Infinity/布尔值/数字字符串，不做坐标夹取。`touch.up` 也要求合法 x/y；会话先发送终点 move，再按 pointer identity 抬起，确保节流期间遗漏的最后坐标不会丢失。
- `pointerId` 为 owner 内的逻辑编号 `0..9`。会话分配全局不冲突的 controller 物理 slot `1..10`（沿用底层 identity 契约），所有 owner 合计最多 10 点；同 owner 多指以及不同 owner 同号均可并存。
- touch down 不可重复；move/up 必须有同 owner 的对应 down。容量不足、错误 identity/乱序报错且不释放其他有效输入。
- `keycode` 是 Android keycode，整数范围 `0..2147483647`；`repeat`/`metastate`/`buttons` 为无符号 32 位整数。可选字段显式 null 非法。整数拒绝 bool 和小数。
- key down 保持按下，up 才释放。同 owner 重复 down 必须 `repeat > 0`；重复 down 仍走 scrcpy key event。不同 owner 同 keycode 采用引用计数，只有首次持有下发 down，最后一个持有者离开才下发 up，避免一个 owner 的 release 打断另一个 owner。
- `hscroll`/`vscroll` 是有限数字，可正可负，可为小数；会话不改写滚动方向或大小，具体 scrcpy 编码/限幅由设备层负责。scroll 包括归一化发生位置及 Android buttons bitmask。
- text 保留原字符串，包括空串、空白、Unicode 和换行，不做旧 `device.text` 的 strip/换行替换。底层使用 `realtime_text` 的 scrcpy `SET_CLIPBOARD(paste=true)`，不调用受 KeyCharacterMap 限制的 legacy `INJECT_TEXT`。这会覆盖设备剪贴板；自动粘贴要求 Android 7+，次屏要求 Android 10+，目标控件需允许粘贴。sequence=0 不请求设备 ACK，成功仅表示发送，不保证应用接受文本。

## 所有权与生命周期

会话在 `_input_lock` 下统一分配 slot、维护按键所有者并串行发送控制事件；不使用拒绝并发的旧 `_manual_input` 上下文。进入一段手动输入时先置 `_manual_touch`，再暂停正在运行且使用 scheduled touch 的 FlowEngine，确保先释放自动触点。只要仍有任一实时触点/键，后续多指、scroll、text、key 不会重复暂停且可穿插。所有触点和键释放后才清除 gate；scroll/text 是瞬时事件，不单独持有 gate。不会自动恢复被暂停的工作流。

`release` 幂等，仅清理当前 owner 的实时触点及按键；不会清理别人的触点、共享按键或自动输入。前端应在 blur、页面销毁、失去控制权、取消手势时发送 release。会话 stop 在关闭设备通道前尝试释放所有实时输入，也清理已登记的 legacy 手势。

通道异常可能发生在部分字节已送达之后，因此 down 先记账再 I/O。设备写入失败时，会话尽力为所有实时 owner 补发 UP，清空本地所有权及 gate，然后将原始异常上报；清理失败不吞掉原事件错误。不保证断开的设备已收到 UP，必须重连；能力丢失也返回错误而非成功。

### 与 legacy 输入共存

旧 `device.touch` 仍使用原接口，不映射为新 owner。为避免它的固定底层 pointer 与分配 slot 冲突，legacy 持续手势与实时持久输入互斥：已有 legacy 手势时新实时输入报错，已有实时触点/键时 legacy touch/tap/swipe/key/text 报错，不改变现有持有者 gate。两段输入之间可自由切换。

### 请求顺序

RpcServer 为 `device.input` 使用独立单 worker FIFO，按读入顺序执行，避免被推理和设备连接的普通任务阻塞；会话锁保证状态原子性。前端仍按 owner 串行等待，确保 down → move → up → release 的逻辑顺序。直接并发调用 handler 不具备 wire FIFO 保障；乱序事件严格报错，不创建隐式 down。

## 显式复制与物理显示电源

新增严格 Android-only RPC：`device.clipboard.copy`、`device.screenPower`（沿用当前 JSON-RPC 错误信封）：

- `device.clipboard.copy {"deviceId":"android:DEVICE"}` → `{"text":"原样 Unicode 文本"}`。仅接受 deviceId，不接受 owner/timeout/其他字段。前端 Ctrl+C 时显式调用；不做后台同步，也不读写主机剪贴板。
- `device.screenPower {"deviceId":"android:DEVICE","on":false}` → `{"ok":true}`。必须恰有 deviceId/on；on 仅接受 JSON boolean。切换物理显示电源，不发送锁屏 POWER 键，不修改视频订阅/帧率。成功只表示控制包发送，不代表 ROM 已执行；某些虚拟屏/设备可能不支持。

设备 identity 规则同 device.input。已停止会话、非 Android、非 scrcpy、未连接或断流均报错，不回退 ADB。复制等待不持有会话锁/输入锁；控制 socket 写入由通道锁串行化，复制接收由单独互斥锁保证只有一个 reader，stop 可关闭 socket 中断等待。

scrcpy 3.3.4 显式设置 `clipboard_autosync=false`。复制发送 GET_CLIPBOARD `08 01`（COPY），读取 device clipboard `type=0 + u32 BE UTF-8 length + bytes`，最大 262139 字节；接受空串，不缓存。跳过 ACK `type=1 + u64 BE sequence` 和 UHID `type=2 + u16 BE id + u16 BE length + bytes`。每次调用总等待预算 2 秒；无响应、断连、非法长度/UTF-8/消息类型报错。GET 回复没有 request ID，任何发送/读取不确定后，该通道禁止再次复制，必须重连，避免迟到回复成为下一次结果；显示电源等发送操作仍可使用健康控制通道。复制无可复制目标时，Android 可能返回既有设备剪贴板；API 不承诺选区变化，Android 7+ 才支持 COPY 注入（次屏 Android 10+）。

**版本差异：3.3.4 SET_DISPLAY_POWER 是 `0a 00` / `0a 01`（boolean off/on），不是旧协议的 mode 0/2。** 服务端将 boolean 转换为底层 Android 显示模式。

上游依据：[control_msg.c](https://github.com/Genymobile/scrcpy/blob/v3.3.4/app/src/control_msg.c)、[ControlMessageReader.java](https://github.com/Genymobile/scrcpy/blob/v3.3.4/server/src/main/java/com/genymobile/scrcpy/control/ControlMessageReader.java)、[Controller.java](https://github.com/Genymobile/scrcpy/blob/v3.3.4/server/src/main/java/com/genymobile/scrcpy/control/Controller.java)、[device_msg.c](https://github.com/Genymobile/scrcpy/blob/v3.3.4/app/src/device_msg.c)。

## 无真机验证

新增测试使用真实 DeviceSession、SyntheticController 触点实现和 fake scrcpy 键盘/滚轮/文本接口，并经真实 RpcServer handler 校验。覆盖多指、多 owner slot 分配/耗尽、键引用计数、暂停一次、legacy 互斥、并发 slot 分配、关闭清理、断流复位、有限数/严格类型/namespace/字段校验及错误信封。
