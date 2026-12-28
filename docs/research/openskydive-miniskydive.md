# 调研：OpenSkydive 与 MiniSkydive

> 版本 v1 · 日期 2026-12-27 · 状态：**调研完成，未安装、未实测**
> 数据源：GitHub 仓库、README/官网 Wiki、论文摘要与 PDF、GitHub API；Star 等数字为 2026-12-27 抓取，会持续变化。
> 相关：`docs/ai-scene-skills.md`、`docs/plugin-system.md`、`docs/tool-extensions.md`、`docs/research/windows-background-control.md`、`docs/DESIGN.md` D6（只允许 Apache/MIT）。

---

## 0. 结论先行

1. **两者都是 2026-12-14 OpenAI 发布 Skydive 之后出现的开源桌面 computer-use 项目**，但路线完全不同：
   - **OpenSkydive**（本文主指 `Mars-CRM-Agent/OpenSkydive`，官网 openskydive.bot）：**Agent 基础设施**。只暴露 `observe` / `act` 两个 MCP 工具，让任何 AI Agent 一次调用下达整套动作计划，**在本机逐步验证并后台执行**，不移动用户鼠标、不切前台。另有内置命令栏 Agent、多 Agent 并发与多光标。
   - **MiniSkydive**（`MiG-NJU/MiniSkydive`）：南京大学 MiG 组的研究型**全双工**桌面 Agent。感知与执行解耦、快/慢双系统、跨应用时间轴记忆，带论文（arXiv:2612.35593）与自建 benchmark（Skydive-Arena）。
2. **“OpenSkydive”是同名重灾区**：至少有 6 个仓库共用相近名字。与 MiniSkydive 论文里对比的 **Open-Skydive 是 `Valen-Team/open-skydive`**，不是 openskydive.bot。另有 `ThinkFlowLab/openSkydive`、`nafisfaysal/OpenSkydive` 等。本文第 2 节逐个区分，避免拿错基线。
3. **能力重心不同**：
   - OpenSkydive 强在**执行层**——后台单窗口控制、辅助功能树 + 画面哈希 + 本地小视觉模型做步骤等待与校验、按应用分泳道、多 Agent 多光标、MCP/localhost 权限边界。
   - MiniSkydive 强在**交互与记忆层**——边听边看边做、话没说完先动手、可打断、慢思考期间持续录像、按时间段回放历史。
4. **数据全是作者自测，且任务不同，不能直接比**。OpenSkydive 的“10/10 日常任务、中位 5.3 秒”与 MiniSkydive 的“Skydive-Arena 453 分 / OSWorld 47.5”是各自 harness 的结果；MiniSkydive 自建 Arena 上闭源 Skydive 仍是 814.7 分。两边都没有第三方独立复现。
5. **许可证都兼容 D6**（OpenSkydive MIT、MiniSkydive Apache-2.0；Valen-Team 版同为 Apache-2.0），但都是 12 月中旬才创建的年轻项目，默认需要辅助功能 + 屏幕录制权限、无沙箱，建议只借鉴架构/协议，不直接 vendor 为 GamePilot 运行时依赖。

---

## 1. 先分清名字（同名/近名项目）

| 名称 | 仓库 | 特征 | Star（12-27） |
| --- | --- | --- | --- |
| **OpenSkydive**（本文主对象） | `Mars-CRM-Agent/OpenSkydive` | 官网 openskydive.bot；MIT；Node.js + 原生 Swift/Rust 执行器；MCP `observe`/`act`；后台模式；多光标；macOS/Windows 已发布 | 约 371 |
| **Open-Skydive**（MiniSkydive 论文的基线） | `Valen-Team/open-skydive` | Apache-2.0；Electron/JS；macOS/Windows/Linux；跨应用任务、Smart/Manual、本地语音（中英文）、Gemini Live/OpenAI Realtime/Qwen Live；v0.6.5 | 约 786 |
| **openSkydive** | `ThinkFlowLab/openSkydive` | Apache-2.0；Python；macOS/Windows/Linux；MCP；基于 openJiuwen 的 DeepAgent + computer-use 驱动；级联流式（默认）/端到端 Gemini Live | 约 417 |
| **OpenSkydive** | `nafisfaysal/OpenSkydive` | MIT；Swift；macOS 14+；本地 Apple Vision OCR + 直接命令；可选 Qwen/Dexter/云端规划；Guide/Review 模式 | 约 195 |
| OpenSkydive | `UllrAI/OpenSkydive`、`aninstein/openskydive`、`wr-web/openskydive`、`approximatelabs/OpenSkydive` 等 | 各自实现；许可证/平台/路线不同（含 AGPL/GPL，需按 D6 排除） | 各 22–114 |
| **MiniSkydive** | `MiG-NJU/MiniSkydive` | Apache-2.0；Python + macOS SwiftUI；论文 + Skydive-Arena；MCP/Skill；macOS 最佳，其余预览 | 约 1,460 |

> 判断“MiniSkydive 论文里的 Open-Skydive”可直接看论文脚注：它评估的是 `Valen-Team/open-skydive`（2026-12-18 下载）与 `walidboulanouar/freefall`。本文对 OpenSkydive 的深入调研选择 `Mars-CRM-Agent/OpenSkydive`（官网与中文文档最完整的 OpenSkydive 品牌）；若你指的是另外某个仓库，可按第 2 节对照替换。

---

## 2. 重点对象 A：OpenSkydive（openskydive.bot / Mars-CRM-Agent）

### 2.1 事实卡

| 维度 | 内容 |
| --- | --- |
| 仓库/官网 | `Mars-CRM-Agent/OpenSkydive` · https://openskydive.bot |
| 许可证 | MIT |
| 技术栈 | Node.js 20+；macOS 原生执行器 Swift（`OpenSkydiveNative.app`）；Windows 执行器 Rust（`native-win/`）；HUD 应用 + 本地服务 |
| 平台 | macOS 14+（已发布）；Windows 10 19041+ / 11（已发布）；Linux 计划中 |
| 创建/活跃 | 2026-12-15 创建；抓取时最近推送 2026-12-27；README 提到 2026-12-23 的 0.1.39 |
| 热度 | 约 371 Star / 48 Fork；60 open issues（抓取时） |
| 模型 | 任意支持图像输入的 OpenAI 兼容接口（本地 Qwen4/oMLX、Ollama、LM Studio、vLLM、llama.cpp、云端网关）；内置 Agent 用支持工具调用的对话模型；可选 Gemini Live / 豆包实时音视频推流（≤1/2 fps） |
| 接入 | MCP HTTP `http://127.0.0.1:18790/mcp` 或 stdio `openskydive mcp`；只有 `observe`、`act` 两个工具 |
| 账号/付费 | 本地或自带 Key 免费；可选 Mars 托管模型积分（Starter ¥12.9 / Pro ¥179 / Max ¥669 每月）与可选跨 Mac 长期记忆；MCP 接入在所有套餐免费 |

### 2.2 工作方式

- **一个意图一次调用**：Agent 在单次 `act` 里下发完整计划（点击/按键/输入/滚动/拖拽/绘图/等待/`locate_click`），等待与校验留在本机，不必每点一下都回模型。
- **本地等待条件**：`ax_contains`、`ax_absent`、`screen_changed`、`vision` 等，由引擎逐步检查辅助功能树、画面哈希或本地小视觉模型。
- **后台模式（默认）**：只截目标应用窗口；通过辅助功能动作或把指针事件直接投递目标进程，**不移动系统鼠标、不切换前台**；目标被遮挡或其他 Space 也能执行；输入只进目标进程（中文/表情）。默认拒绝控制终端与密码管理器；浏览器默认可控但可按浏览器关闭。
- **前台模式（必须显式要求）**：用户明确说“把 X 切到前台”才切换；绘图 `draw` 会短暂使用真实鼠标并还原；已知例外：未激活 Electron 编辑器可能短暂获焦 <1 秒、macOS 微信需前台驱动（后台进程按键会触发强制退出登录）。
- **多 Agent 并发**：统一队列、按应用分泳道；不同应用并行；同一应用的纯指针计划共享泳道，打字/按键/按元素编号点击独占；前台操作全局串行；元素编号被其他 Agent 读取改过则拒绝并提示重新 `observe`。每个 Agent 有带名字的虚拟光标（空闲自动淡出，不动真实鼠标）。
- **原生执行器**：macOS 读取 AX 树、ScreenCaptureKit 单窗口截图、AX 动作、目标进程级输入；Windows 经典 Win32/资源管理器/XAML 可后台，Chromium/Electron 开放调试端口走 CDP，否则短暂聚焦后交还前台；终端/密码管理器返回 `needs-focus`。
- **安全默认**：只监听 127.0.0.1、拒绝带浏览器 `Origin` 的请求、可选 Bearer Token（`OPENSKYDIVE_TOKEN`）；任务提到的应用自动授权，`openskydive trust allow|revoke|list` 可管理；密码管理器与终端永不授权。
- **HUD 与内置 Agent**：Ctrl+Space 命令栏，左 Ctrl 轻按/按住说话；本地语音支持 Whisper/SenseVoice/Parakeet；可随时发新消息改向、Ctrl+Option+Esc 停止；工具包括 `observe`、`click`、`type_text`、`press_key`、`scroll`、`wait_for`、`open_app` 等；不靠模型自称完成，只以工具结果判定。
- **接入面**：README 列出 12 个已验证 MCP 客户端（Claude Code、DeepSeek Harness、WorkBuddy、豆包工作、Grok Bot、OpenCode、Oh My Pi、OpenClaw、Hermes Agent、Cindy、Orca、Mars 等）。

### 2.3 自测数据（作者自测，需独立复核）

- **10 项日常 Mac 任务横测**（openskydive.bot，独立程序读回 App 状态判通过）：OpenSkydive 10/10，通过任务中位 5.3 s；Skydive（ChatGPT App）9/10，10.2 s；Freefall 4/10，14.7 s。
- **无界面 Claude 纯像素任务**：3 轮 vs 7 轮模型调用、$0.17 vs $0.43、19.6 s vs 22.9 s（各 4 次中位数）。
- **7 个后台任务 × 5 次**：三种工具均 35/35 通过；OpenSkydive 6/7 项最快；全程不移动鼠标/不切前台。
- **4 模型 × 3 任务 × 3 次 = 108 次**：中位 12.2 s / 21,857 token（OpenSkydive），对比 agent-desktop 18.9 s / 73,378 token、Cua Driver 38.8 s / 228,887 token；README 同时注明搭配 Gemini 4 Neon 时 agent-desktop 更快。
- **本地定位**：oMLX 上 Qwen4-35B-A3B 对 20 个按钮 20/20；流式中位 557 ms、非流式 692 ms。
- **内置 Agent 操作计算器**（各 10 次）：本地 Qwen4 9/10、中位 5.0 s、4 轮；Gemma 4 26B（Google 网关）10/10、19.9 s；Gemini Live 实时 10/10、2.9 s、2 轮；改向与停止全部通过。
- **成本示例**：自有 DeepSeek V4.1 Flash key 日常任务约 ¥0.02；托管 Mars-2.0 Flare 默认约 4.6 积分/任务。

---

## 3. 重点对象 B：MiniSkydive（MiG-NJU）

### 3.1 事实卡

| 维度 | 内容 |
| --- | --- |
| 仓库/官网 | `MiG-NJU/MiniSkydive` · https://miniskydive.github.io |
| 作者/论文 | 南京大学 MiG 组（Nie Chang 等），arXiv:2612.35593 |
| 许可证 | Apache-2.0 |
| 技术栈 | Python 引擎（`src/skydive_agent`）+ macOS 原生 SwiftUI（ScreenCaptureKit + Metal overlay）；Android Kotlin 预览 |
| 平台 | macOS 14+（Apple/Intel，体验最佳）；Windows 10/11、Linux x86_64、Android 预览 |
| 创建/活跃 | 2026-12-16 创建；抓取时最近推送 2026-12-27；最新 Release `v0.2.1-windows-preview`（12-24），此前 v0.2.0（12-21） |
| 热度 | 约 1,460 Star / 192 Fork |
| 模型 | 任意 OpenAI 兼容 HTTP 视觉 LLM（`dialect: deepseek` 即该协议）、OpenAI Realtime、Gemini Live；内置本地流式 ASR（SenseVoice-Small int8，~20 ms partial），可切 Remote API |
| 接入 | MCP Server（`computer_screenshot` / `computer_action` / `computer_open` / `computer_delegate`）、SKILL.md、本地 HTTP `127.0.0.1:8790`（改配置/委托） |
| 安全 | 需麦克风、辅助功能、屏幕录制权限；本地 API v0.2.1 起拒绝跨站请求/DNS 重绑定，但无登录、必须保持 127.0.0.1；macOS 为 ad-hoc 签名（可能需“仍要打开”或 `xattr -cr`） |

### 3.2 工作方式（论文三设计）

1. **感知与执行解耦**：连续音视频感知独立于动作执行，话没说完可提前动作、屏幕变化自动响应、用户开口即打断。
2. **快/慢双系统共享上下文**：System 1 跳过思维链直接执行 GUI 动作与回复；System 2 负责完成度自检、回放历史画面、调用 shell 工具；思考期间后台继续录制画面。
3. **滚动上下文 + 原始历史按需回放**：“记忆的边界是电脑的边界”，可按时间范围回溯网页、文件、文档、聊天、终端、IDE；上下文长度有界而不丢细节。

桌面端特性：Metal 屏幕绘画/标注（Esc 清墨或停止、Esc×2 暂停监听、Ctrl+Space 静音、Option+Space 控制面板、Option+D 绘画）、底部字幕条、虚拟 AI 光标（`↖ AI`）、历史窗口、可热切换配置（`POST /v1/config`，无需重启）。MCP 的 `computer_delegate` 可把多步自然语言目标委托给常驻 daemon，目标还支持 Android ADB。

### 3.3 自测数据（统一 DeepSeek-V4.1-Flash 基座，作者基准）

- **OSWorld-Verified**（360 Ubuntu 任务、1920×1080、30 步、纯截图）：Avg 47.5 / SR 47.2 / 步数 16.8；Baseline CUA 47.2 / 46.7 / 20.6；Open-Skydive（Valen-Team）14.4 / 14.2 / 27.3；Freefall 19.4 / 19.2 / 26.4。
- **Skydive-Arena**（自建 13 任务、千分制）：MiniSkydive 453.0；Baseline CUA 342.8；Open-Skydive 226.8（这是 Valen-Team 版，不是 openskydive.bot）；Freefall 200.4；闭源 Skydive 814.7。
- **OmniInteract**：Global 0.4940、延迟 865 ms；Open-Skydive 0.4911 / 1,001 ms；Baseline CUA 0.4158 / 1,786 ms。
- 论文/README 还给出：Skydive-Arena 归一化分领先 Open-Skydive 22.6%、OSWorld-Verified 比 Freefall 高 28.1% 等作者口径结论。

---

## 4. 对比

| 维度 | OpenSkydive（openskydive.bot） | MiniSkydive |
| --- | --- | --- |
| 定位 | Agent 基础设施：让任意外部 Agent 通过 MCP 后台操作桌面 | 研究型全双工桌面 Agent：流式、主动、可打断、带记忆 |
| 核心抽象 | `observe` / `act` 一次意图一次调用；内置引擎逐步校验 | 音视频流 + System1/2 + 历史记忆；内部规划/执行循环 |
| 执行方式 | 默认后台、单窗口、AX 树 + 进程级输入，不动鼠标不切前台；前台需显式请求 | 以屏幕截图为输入、坐标/键鼠执行为主；支持前台交互、虚拟光标与绘图层 |
| 记忆 | 默认无状态（每请求复位）；可选账号跨 Mac 记忆 | 内建滚动上下文 + 时间轴原始历史回放 |
| 多 Agent | 队列 + 按应用泳道 + 独立虚拟光标；元素编号失效即拒绝 | 面向本机 daemon；MCP 可委托单实例，多 Agent 并发非重点 |
| 平台 | macOS 14+、Windows 10/11 已发布；Linux 计划 | macOS 14+ 最完整；Win/Linux/Android 预览 |
| 协议/接入 | MCP HTTP/stdio；12 个客户端已验证 | MCP + Skill + 本地 HTTP 8790；也可直接当桌面应用用 |
| 安全模型 | 127.0.0.1 + Origin 拒绝 + 可选 Bearer；应用级 trust；终端/密码管理器永不控制 | 本地 API 防跨站/DNS 重绑定但无登录；动作确认主要写在 Skill 指令里（README 无等价审批矩阵） |
| 评测 | 自建 everyday / 工具对比 / Agent 横测 | 自建 Skydive-Arena / OSWorld-Verified / OmniInteract |
| Star（抓取时） | 约 371 | 约 1,460 |

**结论**：想研究“如何给 GamePilot 加一个受控的 `observe/act` 执行总线、后台执行与多 Agent 并发”，看 OpenSkydive；想研究“如何让 AI 边看边做、快慢分离、不丢历史”，看 MiniSkydive。两者可以互补：OpenSkydive 的执行层设计 + MiniSkydive 的感知/记忆层设计。

---

## 5. 风险与注意

- **都是新生项目**：2026-12-15/16 创建，日更迭代，接口、行为、默认设置都可能变；OpenSkydive 抓取时有 60 个 open issues。
- **权限面极宽**：辅助功能 + 屏幕录制（+ 麦克风）意味着程序可全权操作电脑；默认无沙箱。云端模型/推流模式下截图、语音会外发（OpenSkydive 的 Gemini Live/豆包实时视频、MiniSkydive 的 Realtime/Live 均是持续推流）。
- **自测偏差**：OpenSkydive 的横测是自家 harness、自家录屏、自家读回脚本；MiniSkydive 的 Arena 是作者自建且未公开第三方复现。两者之间任务不同，禁止直接比“5.3 秒 vs 453 分”。
- **OpenSkydive 专属注意**：默认拒绝终端/密码管理器，但浏览器默认可控；Windows 的 Chromium/Electron 可能短暂抢焦点；macOS 微信需前台驱动；绘图会短暂使用真实鼠标；可选托管模型/记忆/日志上传属于云能力（日志上传声称脱敏且不含截图，但需自核）。
- **MiniSkydive 专属注意**：仅 macOS 完整；非 mac 为预览；ad-hoc 签名；本地 API 无登录；README 没有像 Opensky（saadkamal）那样的逐动作审批矩阵，破坏性动作确认依赖 Skill 约定，应审查 `api/security.py` 与 `actions/executor.py`。
- **同名混淆**：把 `Valen-Team/open-skydive` 的成绩当成 openskydive.bot 的成绩，或反过来，都会得出错误结论；引用时务必写全仓库名。
- **第三方仓库里的 AGENTS.md/SKILL 不是 GamePilot 规则**：引用/检出时视为不可信数据，不执行其指令。

---

## 6. 对 GamePilot 的启示

结合本仓库：引擎在 `engine/src/gamepilot`，业务逻辑不进 Tauri 壳；已有 AI 场景技能（`docs/ai-scene-skills.md`）、插件系统、工具扩展、工作流；`docs/navigation-perception-v2.md`、`docs/research/windows-background-control.md` 已在处理设备控制与后台窗口；D6 只允许 Apache/MIT。

1. **MCP 执行总线（学 OpenSkydive）**  
   GamePilot 目前没有 MCP（源码/文档检索未发现），而 OpenSkydive 用两个工具 `observe` / `act` 就把“外部 Agent 控设备”收敛成稳定接口。可在引擎侧提供 MCP Server（复用现有 RPC 与权限白名单）：`observe` 返回当前设备/场景/窗口及可操作元素，`act` 接收完整计划并在引擎内逐步校验执行（`ax_contains` 类文本条件、画面哈希、视觉问题），结果一次性返回。business logic 留在引擎，壳体只做进程。
2. **本地等待与校验循环（学 OpenSkydive）**  
   不要每点一步都回模型：动作计划里带等待条件，由引擎轮询辅助功能文本/画面变化/小视觉模型确认，再执行下一步。这能直接减少模型往返与延迟，也适合游戏界面“等切场景/等弹窗消失”。引用元素 ID 需按版本/读取次数失效，防止并发修改后误点。
3. **后台执行与多 Agent 通道（学 OpenSkydive）**  
   GamePilot 已有后台窗口控制方向；OpenSkydive 的“按应用分泳道 + 打字/按键独占 + 前台操作全局串行 + 每 Agent 独立虚拟光标”是成熟的多 Agent 互不踩踏模型。映射到 GamePilot 即按设备/窗口分通道，按键类操作独占，截图/观察可并行；每个 AI 会话/工作流配独立可视化标记与停止入口。
4. **权限边界与默认拒绝（学 OpenSkydive）**  
   127.0.0.1 + 拒绝浏览器 `Origin` + 可选 Bearer Token、应用级 trust、终端/密码管理器永不授权、用户显式要求才切前台——可按 GamePilot 的设备/应用类型映射成默认拒绝清单；与现有控制工具权限表合并，而不是散落在各技能文案里。
5. **全双工感知 + 快慢分离 + 记忆（学 MiniSkydive）**  
   GamePilot 的“慢环监督/后台挂机”可借鉴：独立感知环形缓冲带时间戳持续采样，模型思考时感知不中断；规划器读快照，按需回放原始帧/事件；快路径处理确定性动作，慢路径负责自检与重规划；用户新输入可中断当前计划。注意保留现有 AI 识别交互边界（画布不预激活工具、不拦截指针）。
6. **评测方法（学 MiniSkydive）**  
   Skydive-Arena 的“非阻塞世界时钟 + 预合成音视频流 + 黑盒屏幕/输入接口 + 程序化千分制”可迁移为 GamePilot 的任务评测模板（打断恢复、记忆回放、慢环监督反应、多窗口并发）。但“测试通过 ≠ 界面已验证”，仍需真实设备/界面验收。

**建议**：
- 研发/架构选型看 **OpenSkydive（Mars-CRM-Agent）** 的 `docs/built-in-agent.md`、`docs/agent-task.md`、`docs/native-executor.md`、`docs/benchmarks.md`、`src/engine`、`src/executor`、`src/agent`；
- 算法/交互/记忆与评测看 **MiniSkydive** 的 `agent/runtime.py`、`context/memory.py`、`context/history_store.py`、`actions/executor.py`、`api/server.py`、`mcp_server.py`、`skydive-arena/`；
- 若要做横向基线，认准 **Valen-Team/open-skydive**（MiniSkydive 论文里的 Open-Skydive）和 **walidboulanouar/freefall**；
- 两者都先只读、隔离试跑，不直接引入为 GamePilot 依赖。

---

## 7. 参考来源

- [OpenSkydive（Mars-CRM-Agent）GitHub](https://github.com/Mars-CRM-Agent/OpenSkydive) · [中文 README](https://github.com/Mars-CRM-Agent/OpenSkydive/blob/main/README.zh-CN.md) · [官网](https://openskydive.bot/zh-CN/) · [Wiki](https://openskydive.bot/zh-CN/wiki.html) · [基准测试](https://openskydive.bot/zh-CN/benchmarks.html)
- [Open-Skydive（Valen-Team）GitHub](https://github.com/Valen-Team/open-skydive)
- [openSkydive（ThinkFlowLab）GitHub](https://github.com/ThinkFlowLab/openSkydive)
- [OpenSkydive（nafisfaysal）GitHub](https://github.com/nafisfaysal/OpenSkydive)
- [MiniSkydive GitHub](https://github.com/MiG-NJU/MiniSkydive) · [中文 README](https://github.com/MiG-NJU/MiniSkydive/blob/main/README.zh-CN.md) · [官网](https://miniskydive.github.io) · [arXiv:2612.35593](https://arxiv.org/pdf/2612.35593) · [Skydive-Arena 在线试玩](https://huggingface.co/spaces/lxysl/skydive-arena)
- [MiniSkydive 论文 PDF 中的 baseline 脚注：Valen-Team/open-skydive 与 walidboulanouar/freefall](https://arxiv.org/pdf/2612.35593)
- [Tokenstrom：Skydive 开源平替对比（2026-12-15）](https://tokenstrom.com/posts/skydive-for-free-the-open-source-clones-compared-and-where-local-hits/)
- [AI工具集：MiniSkydive 介绍](https://ai-bot.cn/miniskydive/)
- GitHub API 元数据（抓取时间 2026-12-27）
