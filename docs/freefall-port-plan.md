# Freefall 借鉴落地计划（不含 MCP）

来源：`freefall`（MIT，Copyright (c) 2026 Freefall contributors）。只移植思路和必要代码，
复用代码时保留其版权与许可声明。业务逻辑留在 `engine/src/gamepilot`，Tauri 壳只做
原生能力（窗口、进程、全局快捷键、麦克风桥）与 RPC 转发。

## 不重复做

GamePilot 已有：Android/iOS/PC 窗口设备、抓图（scrcpy / WGC / PrintWindow / Quartz）、
PC 窗口输入（SendInput / SendMessage / CGEventPostToPid / 坐标 AXPress）、多设备、输入锁、
AI 工具循环与三档权限、工作流/后台任务、审计记录。Linux 桌面端与 MCP 本轮不做。

## 阶段 1：PC 窗口控制安全底座

- [x] 1.1 目标身份校验：Windows 绑定 pid + 进程启动时间，macOS 绑定 pid + 进程启动时间；
  每次抓图/输入前复核，窗口句柄被系统复用即拒绝并给出中文提示。输入前刷新目标，
  不再依赖上一帧的缓存窗口信息。
- [x] 1.2 Windows 后台按键/文本投递给目标焦点控件（线程 focus → caret → active →
  顶层窗口），鼠标仍投递给屏幕点下最深的子窗口。
- [x] 1.3 全局 Esc×2 急停：引擎侧监听（Windows 键盘钩子 / macOS event tap），触发后停止运行中的工作流、
  后台任务、AI 会话并释放按住的键鼠；仅在有活动任务时生效。
- [x] 1.4 用户接管：PC 前台（全局）输入模式下，Windows 通过按键中断自动化并释放按住的键鼠，
  Windows 前台 AI 控制会话中，用户移动、点击或滚轮也会接管并放弃鼠标归位；macOS 支持按键/点击/滚动接管。
  后台消息模式不受影响。AI 工具调用由引擎输入租约仲裁，Esc×2 全局急停兜底。
- [x] 1.5 帧变化门控：引擎侧提供可复用的 ChangeGate（缩略图亮度差 + 心跳），供 AI 连续
  画面与后续实时语音使用；不改变界面推流语义。模块与测试已就绪，阶段 2 接入。

## 阶段 2：实时语音 MVP

- [x] 2.1 全局按住说话：引擎全局输入监听发出 `voice.ptt`（默认 Ctrl+Alt+Space），前端
  `getUserMedia` 采集、松键结束；WebView 不支持麦克风时给出明确提示（引擎侧采集回退未做）。
- [x] 2.2 引擎 STT 通道：新增 `ai.stt`（OpenAI `/audio/transcriptions`、DeepSeek `/v1/tools/asr`、
  多模态对话模型 `input_audio` 三种协议）；设置 → 语音里配置模型，Base URL/Key 可复用当前
  AI 模型，音频不落盘。
- [x] 2.3 识别文本直接发到现有 AI 会话；失败/静音给出清晰提示。
- [x] 2.4 停顿过滤 + 提前转写：全静音录音不送识别、首尾静音裁掉；按住说话时说完停顿
  （默认 250ms）先转写快照，松键没有新语音就直接用提前结果，又说话了才重新转写整段。
  连续常听 / partial 触发暂不做。
- [x] 2.5 可选本地 STT：`local-stt` 额外依赖 + sherpa-onnx；SenseVoiceSmall INT8、词表和 Silero VAD
  按需下载到配置目录、逐文件 SHA-256 校验；`ai.stt` 支持 `protocol=local`，不需要 Base URL / Key。
- [x] 2.6 朗读回复：WebView 系统 `speechSynthesis`，默认关闭；设置 → 语音里的「朗读回复」开启。

## 阶段 3：macOS 辅助功能增强

- [x] 文本写入回读校验、AXFocused、AXConfirm/AXCancel。
- [x] 坐标命中的元素必须属于绑定进程；输入框聚焦/按钮 AXPress 前即时复核角色/动作。
  不跨指令保留元素引用，所以不做跨步快照。
- [x] 识别到的密码/安全字段默认拒绝输入（`secure_guard=0` 可关闭）；拿不到 AX 焦点
  （游戏/自绘界面）自动回退键盘事件，避免游戏设备被卡死。

## 阶段 4：Windows UIA 桌面应用模式

- [x] UIA 元素表（按需枚举目标窗口子树，不跨指令缓存；Value 只在输入时读）与
  Invoke/Toggle/Select/Expand/SetValue/Focus。
- [x] 作为独立“桌面应用”模式（`strategy=uia`，窗口选择器新增「桌面应用」按钮，默认仍
  classic 不动游戏窗口设备）；用 comtypes（Windows 平台依赖）。
- [x] 密码字段不缓存、不可读、默认拒绝输入；classic 模式不启用 UIA（游戏设备豁免）。

## 阶段 5：AI 安全与低延迟

- [x] 5.1 逐动作确认：通用确认弹窗（倒计时默认拒绝）；覆盖工作流、改键位、启动后台任务
  执行前必须确认；模型把拒绝当工具失败继续收敛。发送/删除/支付/凭证类工具以后新增时在
  `tool-risk.ts` 加规则。
- [x] 5.2 外发同意与披露：首次把画面（截图）/语音发给某个服务前确认并记住该服务；
  前后端错误信息都做 API Key / token 脱敏。
- [x] 5.3 本地即时命令（开始/运行、停止、状态直接操作当前工作流）+ 本地工具风险判定
  （快决策门；未引入单独的判定模型）。
- [ ] 5.4 延迟埋点已做（model/tool/confirm 本地 JSONL，最近 200 条）；流式工具参数提前
  执行未做——引擎仍在流结束时聚合 tool_calls，提前执行半截 JSON 风险大，暂留。

## 阶段 6：进阶

- [x] 连续语音模式：基于现有 STT/chat/TTS，本地 VAD 停顿约 0.9 秒自动结束一句、自动发送，
  朗读回复读完后再继续听；「连续」开关可随时关闭，按住说话与连续模式互斥。
- [ ] 全双工 Live 语音（Gemini Live / OpenAI Realtime）——当前网关只有 chat / decisions /
  embedding 模型，没有 realtime 模型和可用 Key，暂不能实测；需要时再接入。
- [x] 屏幕 Overlay / dry-run：AI 会话「演练」开关打开后，设备点击/滑动/按键工具不执行，
  在单画面和多开瓦片画面上标出落点、滑动方向与动作标签。
- [ ] 可选：StreamGuard 式行命令协议仅用于连续设备操作（不替换现有 function calling）——暂缓。

## 验收

- 每个阶段对应 `engine/tests` 与前端测试通过；`uv run ruff check`、`eslint` 不新增问题。
- 无法在真机验证的平台行为必须在说明里写清楚，不把单测当界面已验证。
