"""协议常量：前后端共享的契约版本与信封约定。

契约变更规则（docs/CONVENTIONS.md §5）：
- 新增可选字段 / 新增方法：向后兼容，不改 PROTOCOL_VERSION
- 删除字段 / 改字段语义 / 改事件名：破坏性变更，PROTOCOL_VERSION += 1，
  并同步更新 docs/rpc.md 与前端 TS 类型
"""

from __future__ import annotations

# 3：模型类型改为显式登记值 `prompt` / `fixed`（不再返回 `yoloe` / `detect`）：
#    `yolo.models.details[].modelType` 语义变更 + 增加 `registered`；`yolo.status.runtime`
#    增加 `modelRegistered`（破坏性变更，见 docs/rpc.md §6）
PROTOCOL_VERSION = 3

# stdio 分帧：NDJSON（每行一个 JSON 对象，UTF-8）
FRAMING = "ndjson"

# JSON-RPC 2.0 标准错误码
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

# 引擎 → 前端 的通知方法（无 id，不期待响应）
NOTIFY_READY = "engine.ready"
NOTIFY_DEVICE_CONNECTING = "device.connecting"
NOTIFY_DEVICE_LIST_CHANGED = "device.list.changed"
# 只有拿到 scrcpy 的首帧才算连好（拿不到就报 failed，不再回退 ADB 截图）。
NOTIFY_DEVICE_CONNECTED = "device.connected"
# 当前工作流切换（界面顶栏跟着变）
NOTIFY_PROJECT_CHANGED = "project.changed"
NOTIFY_DEVICE_DISCONNECTED = "device.disconnected"
NOTIFY_DEVICE_FAILED = "device.failed"
NOTIFY_DEVICE_CAPTURE_PAUSED = "device.capture.paused"
NOTIFY_DEVICE_RECOVERED = "device.recovered"  # 视频恢复；可带 channel、linkNote
NOTIFY_LOG = "engine.log"
NOTIFY_EVENT = "engine.event"
NOTIFY_FRAME = "engine.frame"
NOTIFY_OCR_PROGRESS = "ocr.progress"
NOTIFY_OCR_RESULT = "ocr.result"
NOTIFY_YOLO_PROGRESS = "yolo.progress"
NOTIFY_MODEL_COMPONENT_PROGRESS = "modelComponent.progress"
NOTIFY_EXTENSION_PROGRESS = "extension.progress"
NOTIFY_MODEL_TRAIN_PROGRESS = "model.train.progress"
# AI 会话：流式回复（delta 里带 content / reasoning，done 结束）
NOTIFY_AI_CHAT = "ai.chat.event"
# 本地 STT 模型下载状态：{spec, state: downloading|ready|error, progress, error?}
NOTIFY_AI_STT_LOCAL_PROGRESS = "ai.stt.local.progress"
NOTIFY_AGENT = "agent.event"
NOTIFY_SAFETY_STOP = "safety.stop"  # 全局急停已触发：params={reason, stopped}
NOTIFY_SAFETY_INTERRUPT = "safety.interrupt"  # 用户接管：params={reason, stopped}
NOTIFY_VOICE_PTT = "voice.ptt"  # 全局按住说话：params={state: "down"|"up"}
NOTIFY_LIVE_VIDEO = "live.video.event"

# 前端 → 引擎 的请求方法（完整清单见 docs/rpc.md）
METHOD_PING = "engine.ping"
METHOD_EVENTS_SUBSCRIBE = "engine.events.subscribe"  # 显式协商批量步骤事件
METHOD_INFO = "engine.info"
#: 这台机器的运行环境快照（adb 路径/版本、5037 占用、设备列表…）：跑不起来时先看它
METHOD_DIAGNOSTICS = "engine.diagnostics"
METHOD_SHUTDOWN = "engine.shutdown"
METHOD_MODEL_COMPONENT_LIST = "modelComponent.list"
METHOD_MODEL_COMPONENT_INSTALL = "modelComponent.install"
METHOD_MODEL_COMPONENT_REMOVE = "modelComponent.remove"
METHOD_MODEL_COMPONENT_STOP = "modelComponent.stop"
METHOD_EXTENSION_LIST = "extension.list"
METHOD_EXTENSION_INSTALL = "extension.install"
METHOD_EXTENSION_CREATE = "extension.create"
METHOD_EXTENSION_REMOVE = "extension.remove"
METHOD_EXTENSION_ROLLBACK = "extension.rollback"
METHOD_EXTENSION_ENABLE = "extension.enable"
METHOD_EXTENSION_COMMAND = "extension.command"
METHOD_EXTENSION_VIEW = "extension.view"
METHOD_EXTENSION_ACTION = "extension.action"
METHOD_EXTENSION_INVOKE = "extension.invoke"
METHOD_EXTENSION_REGISTRY = "extension.registry"
METHOD_EXTENSION_REGISTRY_INSTALL = "extension.registry.install"

# 设备（多设备：所有设备相关方法与通知都带 deviceId，见 docs/rpc.md）
METHOD_DEVICE_LIST = "device.list"
# macOS 本机窗口枚举（界面上的窗口选择器用；也可手动输句柄）
METHOD_MAC_WINDOWS = "mac.windows"
# 本机窗口枚举（统一入口：Windows 用 EnumWindows，macOS 用 CGWindowList）。界面上的
# 窗口选择器用它列出可以**绑定**的窗口；选中后按返回的 uri 连接（Windows://?hwnd=… / Mac://?window=…）
METHOD_WINDOW_LIST = "window.list"
# 在屏幕上直接点一个窗口来绑定（比在列表里翻找更快）：轮询全局左键 + WindowFromPoint
METHOD_WINDOW_PICK = "window.pick"
METHOD_DEVICE_CONNECT = "device.connect"
METHOD_DEVICE_APPS = "device.apps"
METHOD_DEVICE_APP_START = "device.app.start"
METHOD_DEVICE_SHOW_TOUCHES_GET = "device.showTouches.get"
METHOD_DEVICE_SHOW_TOUCHES_SET = "device.showTouches.set"
METHOD_DEVICE_VIRTUAL_DISPLAY_CREATE = "device.virtualDisplay.create"
METHOD_DEVICE_APK_INSTALL = "device.apk.install"
METHOD_DEVICE_DISCONNECT = "device.disconnect"
METHOD_DEVICE_ADB_RESTART = "device.adb.restart"
# Android 无线调试（adb over Wi-Fi）：mDNS 发现 / 配对 / 连接 / USB 转 TCP
METHOD_DEVICE_WIRELESS_SCAN = "device.wireless.scan"
METHOD_DEVICE_WIRELESS_CONNECT = "device.wireless.connect"
METHOD_DEVICE_WIRELESS_PAIR = "device.wireless.pair"
METHOD_DEVICE_WIRELESS_ENABLE = "device.wireless.enable"
METHOD_DEVICE_STATUS = "device.status"
# UI 告知引擎"这台设备我只看 N fps"（0 = 不推帧，识别与状态机照常跑）
METHOD_DEVICE_STREAM = "device.stream"
# 手动控制（画面栏直接操作设备）
METHOD_DEVICE_INPUT = "device.input"  # owner-scoped Android scrcpy touch/key/scroll/text/release
METHOD_DEVICE_CONTROL_ACQUIRE = "device.control.acquire"  # interactive AI input ownership
METHOD_DEVICE_CONTROL_RELEASE = "device.control.release"
METHOD_DEVICE_CONTROL_CANCEL = "device.control.cancel"
METHOD_DEVICE_POINTER_END = "device.control.pointer.end"
# 卡键兜底：释放所有实时输入 owner 的触点/按键（触屏一直按着不放时用）
METHOD_DEVICE_RELEASE = "device.release"
METHOD_MAPPING_ACTION = "mapping.action"
METHOD_MAPPING_RELEASE = "mapping.release"
METHOD_MAPPING_HEARTBEAT = "mapping.heartbeat"
METHOD_DEVICE_CLIPBOARD_COPY = "device.clipboard.copy"
METHOD_DEVICE_SCREEN_POWER = "device.screenPower"
# 示范数据采集：画面 + 当时的操作，落盘供后续训练整理
METHOD_DATASET_SAVE = "dataset.save"
# 回放已录示范：列目录 / 读动作 / 取某一帧
METHOD_DATASET_LIST = "dataset.list"
METHOD_DATASET_READ = "dataset.read"
METHOD_DATASET_FRAME = "dataset.frame"
METHOD_DEVICE_TOUCH = "device.touch"  # 实时触控：phase=down/move/up
METHOD_DEVICE_TAP = "device.tap"
METHOD_DEVICE_SWIPE = "device.swipe"
METHOD_DEVICE_SCROLL = "device.scroll"
METHOD_DEVICE_KEY = "device.key"
METHOD_DEVICE_KEYBOARD = "device.keyboard"
METHOD_DEVICE_HELD_KEYS = "device.keyboard.hold"
METHOD_DEVICE_POINT = "device.point"
METHOD_DEVICE_TEXT = "device.text"
METHOD_DEVICE_UI_SNAPSHOT = "device.ui.snapshot"

# 工作区层（= 项目，同一个东西；可以有多个，用户自己选文件夹，最近使用列表 + 显示名
# 持久化在 config.json）：工作区 › 工作流，契约见 docs/WORKSPACE-CONTRACT.md v4
METHOD_WORKSPACE_LIST = "workspace.list"
METHOD_WORKSPACE_ADD = "workspace.add"
METHOD_WORKSPACE_REMOVE = "workspace.remove"
METHOD_WORKSPACE_TREE = "workspace.tree"
# 工作流层：工作流 = 一张状态图（工作区根下的直接子目录）
METHOD_WORKFLOW_CREATE = "workflow.create"
METHOD_WORKFLOW_DUPLICATE = "workflow.duplicate"
METHOD_WORKFLOW_RENAME = "workflow.rename"
METHOD_WORKFLOW_DELETE = "workflow.delete"
# 导出 / 导入：**整个工作流目录**打成 zip（清单 + 内容文件 + templates/ + 训练标注，
# 跳过 .runs 执行证据），导入回来是当前工作区里的一个新工作流
METHOD_WORKFLOW_EXPORT = "workflow.export"
METHOD_WORKFLOW_IMPORT = "workflow.import"
# 当前工作流的读取 / 切换（RPC 名字按契约保留 project.*，跟已取消的「项目」层级无关）
METHOD_PROJECT_GET = "project.get"
METHOD_PROJECT_SET = "project.set"
METHOD_TEMPLATE_IMAGE = "template.image"
# 录制：把手动操作变成工作流里的一步
METHOD_RECORD_ACTION = "record.action"
# 图编辑器（legacy）：加/改/删 nodes/edges；flow.steps 非空时引擎会拒绝
METHOD_GRAPH_NODE_ADD = "graph.node.add"
METHOD_GRAPH_NODE_UPDATE = "graph.node.update"
METHOD_GRAPH_NODE_REMOVE = "graph.node.remove"
METHOD_GRAPH_EDGE_ADD = "graph.edge.add"
METHOD_GRAPH_GET = "graph.get"
METHOD_GRAPH_SAVE = "graph.save"
# 策略树：工作流目录下的独立 policy.json（与 graph.json 平级、互不影响）
METHOD_POLICY_GET = "policy.get"
METHOD_POLICY_SAVE = "policy.save"
METHOD_POLICY_VALIDATE = "policy.validate"
# 策略运行（设备级；与步骤链/状态机 run 互斥）
METHOD_POLICY_RUN_START = "policy.run.start"
METHOD_POLICY_RUN_STOP = "policy.run.stop"
METHOD_POLICY_RUN_STATUS = "policy.run.status"
# Jev 自动化：工作流目录下的 jev.json（与 graph.json / policy.json 平级）
METHOD_JEV_GET = "jev.get"
METHOD_JEV_SAVE = "jev.save"
METHOD_JEV_TEST = "jev.test"
# Jev 运行（设备级；与工作流 run、策略运行互斥）
METHOD_JEV_RUN_START = "jev.run.start"
METHOD_JEV_RUN_STOP = "jev.run.stop"
METHOD_JEV_RUN_STATUS = "jev.run.status"

# 录制与调参
METHOD_RECORD_TEMPLATE = "record.template"
#: 框一块区域 + 填要认的字 → 注册 OCR 识别器（"录一段文字"）
METHOD_RECORD_OCR = "record.ocr"
METHOD_RECOGNIZER_ENABLED = "recognizer.enabled"
METHOD_RECOGNIZER_THRESHOLD = "recognizer.threshold"
METHOD_RECOGNIZER_SEARCH = "recognizer.search"
#: 不录模板直接注册识别器（AI/语义型识别器用，例如 type: "yolo"）
METHOD_RECOGNIZER_CREATE = "recognizer.create"
#: 给 AI 识别器追加一个示例框（参考帧 = 当前画面）
METHOD_RECOGNIZER_EXAMPLE = "recognizer.example"
#: 读取/更新 AI 识别器（素材区编辑用）
METHOD_RECOGNIZER_DETAIL = "recognizer.detail"
METHOD_RECOGNIZER_UPDATE = "recognizer.update"
#: 独立工作流训练标注（不创建/修改识别器参考）。
METHOD_RECOGNIZER_ANNOTATIONS_SAVE = "recognizer.annotations.save"
METHOD_RECOGNIZER_ANNOTATIONS_LOAD = "recognizer.annotations.load"
#: 弹窗「实时检测」预览：用示例框 + 调参在当前画面上跑一次
METHOD_RECOGNIZER_PREVIEW = "recognizer.preview"
#: 运行时判定快照：viewed 引擎最近一次判定 + 命中/未命中原因（预览让路、结果过期…）
METHOD_RECOGNIZER_LIVE = "recognizer.live"
#: 按已保存的识别器参数在当前帧同步试跑一次（与运行时同参数，会暂停运行时约 3 秒）
METHOD_RECOGNIZER_PROBE = "recognizer.probe"
#: 最近的帧（AI 标注弹窗前后翻帧挑参考）
METHOD_RECOGNIZER_FRAMES = "recognizer.frames"
#: 帧缓冲元信息 / 按帧号取单帧（1000 帧回放用，避免一次传千张图）
METHOD_RECOGNIZER_FRAME_META = "recognizer.frames.meta"
METHOD_RECOGNIZER_FRAME_AT = "recognizer.frame"
# AI 弹窗录制：磁盘持久化帧，不受实时预览的滚动缓冲限制。
METHOD_RECORDING_START = "recording.start"
METHOD_RECORDING_STOP = "recording.stop"
METHOD_RECORDING_META = "recording.meta"
METHOD_RECORDING_FRAME_AT = "recording.frameAt"
#: 时间轴缩略图（长边默认 160，磁盘缓存）；不是整帧预览。
METHOD_RECORDING_THUMB_AT = "recording.thumbAt"
METHOD_RECORDING_DELETE = "recording.delete"
#: 时间轴框选后删除已录制帧（不删除整段录制）
METHOD_RECORDING_DROP_FRAMES = "recording.dropFrames"
#: Read-only duplicate scan: {deviceId, recordingId, threshold: 0..1} -> {indices, scanned}.
METHOD_RECORDING_FIND_DUPLICATES = "recording.findDuplicates"
#: 画面栏截图保存 / MP4 录制（独立于 AI 标注帧录制）
METHOD_RECORDING_SCREENSHOT = "recording.screenshot"
METHOD_RECORDING_VIDEO_START = "recording.video.start"
METHOD_RECORDING_VIDEO_STOP = "recording.video.stop"
METHOD_RECORDING_VIDEO_STATUS = "recording.video.status"
#: Durable annotation metadata + self-contained finished recording snapshots.
METHOD_ANNOTATION_PROJECT_SAVE = "annotationProject.save"
METHOD_ANNOTATION_PROJECT_OPEN = "annotationProject.open"
#: AI 模型列表/切换/导入（组件 models/ 里的 .pt）
METHOD_YOLO_MODELS = "yolo.models"
METHOD_YOLO_SET_MODEL = "yolo.model.set"
METHOD_YOLO_ADD_MODEL = "yolo.model.add"
#: 加载权重检查类型/类别并写回登记（不切换当前模型）
METHOD_YOLO_INSPECT_MODEL = "yolo.model.inspect"
#: 删除模型文件（`.pt` + 同名 `.json`；当前选中的模型拒绝删除）
METHOD_MODEL_REMOVE = "model.remove"
METHOD_RECOGNIZER_REMOVE = "recognizer.remove"
METHOD_RECOGNIZER_RENAME = "recognizer.rename"

# 离线 OCR（PP-OCRv4 Mobile ONNX 按需下载、加载与框选/整屏文字识别）
METHOD_OCR_STATUS = "ocr.status"
METHOD_OCR_LOAD = "ocr.load"
METHOD_OCR_RECOGNIZE = "ocr.recognize"
METHOD_OCR_CANCEL = "ocr.cancel"

# AI 识别组件（可选下载：独立 worker + torch + 模型；提示模型与固定类别模型共用）
METHOD_YOLO_STATUS = "yolo.status"
#: 后台预热 worker（加载模型，不跑推理）
METHOD_YOLO_WARMUP = "yolo.warmup"
#: 辅助标注模型预热（本地 YOLOE 的独立 worker；切到该引擎时先加载，首次标注不用等）
METHOD_YOLO_ASSIST_WARMUP = "yolo.assist.warmup"
#: 数据标注专用的 YOLOE 单帧标注（独立 worker 池，与运行时识别 `recognizer.preview` 语义分开）
METHOD_ASSIST_ANNOTATE = "assist.annotate"
METHOD_YOLO_INSTALL = "yolo.install"
METHOD_YOLO_REMOVE = "yolo.remove"

# 单目深度估计（导入 .onnx 深度模型 → 截图转相对深度图，导航深度预览/避障用）
METHOD_DEPTH_STATUS = "depth.status"
METHOD_DEPTH_MODEL_ADD = "depth.model.add"
METHOD_DEPTH_ESTIMATE = "depth.estimate"

# 导航地图（自动寻路）：地图存储 / 处理 / 当前画面采集 / 多图自动拼接
METHOD_NAV_MAP_LIST = "nav.map.list"
METHOD_NAV_MAP_CREATE = "nav.map.create"
METHOD_NAV_MAP_IMPORT = "nav.map.import"
METHOD_NAV_MAP_LOAD = "nav.map.load"
METHOD_NAV_MAP_SAVE = "nav.map.save"
METHOD_NAV_MAP_DELETE = "nav.map.delete"
METHOD_NAV_MAP_PREVIEW = "nav.map.preview"
METHOD_NAV_MAP_PIXEL = "nav.map.pixel"
METHOD_NAV_MAP_PRESET = "nav.map.preset"
METHOD_NAV_CAPTURE = "nav.capture"
METHOD_NAV_STITCH = "nav.stitch"
#: 小地图采集（按设备当前画面持续拼图；同一设备只允许一个扫描）
METHOD_NAV_SCAN_START = "nav.scan.start"
METHOD_NAV_SCAN_STATUS = "nav.scan.status"
METHOD_NAV_SCAN_PAUSE = "nav.scan.pause"
METHOD_NAV_SCAN_STOP = "nav.scan.stop"
METHOD_NAV_SCAN_CANCEL = "nav.scan.cancel"
METHOD_NAV_ROUTE_PLAN = "nav.route.plan"
METHOD_NAV_POSE = "nav.pose"
METHOD_NAV_FACING = "nav.facing"
METHOD_NAV_FACING_SAMPLE = "nav.facing.sample"
#: 人工标注驱动的导航感知资料与观测；不触发设备移动。
METHOD_NAV_PERCEPTION_LOAD = "nav.perception.load"
METHOD_NAV_PERCEPTION_SAVE = "nav.perception.save"
METHOD_NAV_PERCEPTION_OBSERVE = "nav.perception.observe"

# 训练数据（M0）：扫当前工作区 yolo 示例 → 体检 / 导出标准 YOLO 数据集
METHOD_MODEL_DATASET_PREVIEW = "model.dataset.preview"
METHOD_MODEL_DATASET_EXPORT = "model.dataset.export"
#: 工具内训练（PIVOT v1）：后台起训练子进程，进度走 `model.train.progress` 通知
METHOD_MODEL_TRAIN_START = "model.train.start"
METHOD_MODEL_TRAIN_STATUS = "model.train.status"
METHOD_MODEL_TRAIN_CANCEL = "model.train.cancel"
#: 分类器登记表（`config_dir()/classifiers/`）：列表 / 训练报告 / 删除
METHOD_CLASSIFIER_MODELS = "classifier.models"
METHOD_CLASSIFIER_REPORT = "classifier.report"
METHOD_CLASSIFIER_REMOVE = "classifier.remove"

# AI 会话（OpenAI 兼容接口；模型配置由界面随请求传入，引擎不落盘 api key）
METHOD_AI_CHAT = "ai.chat"
METHOD_AI_CHAT_CANCEL = "ai.chat.cancel"
#: 拉取 OpenAI 兼容服务端的模型列表（设置 → AI 模型里选模型用）
METHOD_AI_MODELS = "ai.models"
#: 语音转文字（音频 base64 随请求传入，不落盘）
METHOD_AI_STT = "ai.stt"
#: 本地语音模型：列出/下载
METHOD_AI_STT_LOCAL_STATUS = "ai.stt.local.status"
METHOD_AI_STT_LOCAL_INSTALL = "ai.stt.local.install"
METHOD_LIVE_VIDEO_START = "live.video.start"
METHOD_LIVE_VIDEO_PUSH = "live.video.push"
METHOD_LIVE_VIDEO_TOOL_RESULT = "live.video.tool_result"
METHOD_LIVE_VIDEO_TASK_OUTCOME = "live.video.task_outcome"
METHOD_LIVE_VIDEO_INTERRUPT = "live.video.interrupt"
METHOD_LIVE_VIDEO_STOP = "live.video.stop"
METHOD_LIVE_VIDEO_PUSH_FRAME = "live.video.push_frame"
METHOD_LIVE_VIDEO_BRAIN_NOTICE = "live.video.brain_notice"
METHOD_LIVE_VIDEO_INSTRUCTION = "live.video.instruction"
METHOD_LIVE_VIDEO_FRAME = "live.video.frame"
METHOD_LIVE_VIDEO_TARGET = "live.video.target"
METHOD_LIVE_VIDEO_CONTINUE = "live.video.continue"
# 单工自动化的持久时间轴与画面回看（只由前端直控会话读写）
METHOD_AUTOMATION_HISTORY_APPEND = "automation.history.append"
METHOD_AUTOMATION_HISTORY_RECALL = "automation.history.recall"
#: 游戏操作模型（GameScaling 等「帧 → 动作」策略模型）单次预测
METHOD_ACTION_PREDICT = "action.predict"
#: 引擎侧后台动作任务（设备锁 + 预算 + 可停止）
METHOD_AGENT_RUN = "agent.run"
METHOD_AGENT_CANCEL = "agent.cancel"
METHOD_AGENT_TASKS = "agent.tasks"

# 运行控制
# 变量（"黑板"）：改运行期变量值（不写回工作流）
METHOD_VARIABLE_SET = "variable.set"
# 调试：只执行一个动作（"单独跑这一步"），不影响状态机位置
METHOD_ACTION_RUN = "action.run"
METHOD_RUN_RESUME = "run.resume"  # 断点暂停后继续
METHOD_RUN_STEP = "run.step"  # 单步：执行完当前这一步再停
METHOD_BREAKPOINT = "run.breakpoint"  # 设/清断点（edgeId）
METHOD_RUN_START = "run.start"
METHOD_RUN_STOP = "run.stop"
METHOD_RUN_STATUS = "run.status"  # 重载后恢复权威运行列表
METHOD_TIMELINE = "timeline.get"
METHOD_RUN_EVIDENCE = "run.evidence"  # 最近一次运行的证据目录
METHOD_EVIDENCE_IMAGE = "evidence.image"  # 按文件名取一张证据截图
