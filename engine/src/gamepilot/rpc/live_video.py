"""RPC adapter for MiniCPM-o audio+video duplex sessions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..core.live_frame import capture_live_frame
from ..core.live_tap import TAP_FORMAT
from ..core.live_video import LiveVideoConfig, LiveVideoHub
from ..protocol import (
    METHOD_LIVE_VIDEO_BRAIN_NOTICE,
    METHOD_LIVE_VIDEO_FRAME,
    METHOD_LIVE_VIDEO_INSTRUCTION,
    METHOD_LIVE_VIDEO_INTERRUPT,
    METHOD_LIVE_VIDEO_PUSH,
    METHOD_LIVE_VIDEO_PUSH_FRAME,
    METHOD_LIVE_VIDEO_START,
    METHOD_LIVE_VIDEO_STOP,
    METHOD_LIVE_VIDEO_TASK_OUTCOME,
    METHOD_LIVE_VIDEO_TOOL_RESULT,
    NOTIFY_LIVE_VIDEO,
)
from .params import optional_str, require_str

if TYPE_CHECKING:
    from .session import SessionManager
    from .stdio import RpcServer

HUB: LiveVideoHub | None = None

_PLATFORM_LABELS = {
    "android": "当前设备是 Android 手机",
    "windows": "当前设备是 Windows 窗口",
    "ios": "当前设备是 iOS 设备",
    "macos": "当前设备是 macOS 窗口",
}


def _default_prompt(device_kind: str = "", *, dual_brain: bool = False) -> str:
    platform = _PLATFORM_LABELS.get(device_kind.strip().lower(), "当前设备平台以实际可用工具为准")
    base = (
        "你是一个自然、简洁的中文实时音视频助手。你会同时收到用户麦克风和当前设备画面；"
        f"{platform}。用户插话时停止当前回答并倾听。普通问答直接回答。"
        "只响应用户对助手说的话。键盘、风扇、脚步、电视等背景声和旁人对话不是给你的指令，忽略它们，"
        "不要回复，也不要因此打断正在进行的任务。"
        "直接工具只用于用户完整目标本身就是一个动作的情况（例如“返回一下”“打开设置”“打开微信”“往上滑”“音量加一”）。"
        "如果用户要在应用或系统里完成一件事（例如换壁纸/背景、改亮度、连 Wi-Fi、设铃声、找内容、搜索、修改设置、安装应用），"
        "即使第一步看起来只是打开设置或点一个按钮，也必须一开始就直接调用 delegate_task，把完整目标交给 Agent；"
        "不要先自己打开应用或做完一半再委派。"
        "当前可直接调用的单步工具："
        "Android 的返回、主页、最近任务、菜单、音量、电源用 android_key；启动应用用 android_launch_app；"
        "上/下/左/右滑动用 swipe_direction，任意坐标滑动用 swipe_screen。"
        "Windows 的显示桌面、任务视图、切换/关闭窗口、资源管理器、运行、设置、锁屏、搜索、快速设置、"
        "剪贴板、任务管理器、截图、复制粘贴等系统快捷键用 windows_shortcut；其他按键组合用 press_key。"
        "macOS 的聚焦搜索、切换/关闭/退出应用、最小化、复制粘贴、锁屏、截图、调度中心等系统快捷键用 macos_shortcut；"
        "其他按键组合用 press_key。iOS 的主屏幕、锁屏、音量、静音、Siri 用 ios_key；"
        "点击、滑动、输入分别用 tap_screen、swipe_direction 或 swipe_screen、type_text。"
        "电脑窗口（Windows/macOS）的鼠标滚轮用 mouse_scroll（direction 为 up/down）；"
        '右键点击用 tap_screen 并传 button="right"。'
        "只使用当前设备平台对应的工具。"
        "画面上若有用户手绘的红色圈注/线条，是在指代他想操作的元素；"
        "结合语音理解，先确认标注对应的目标，再直接操作。"
        f"{TAP_FORMAT}左右键都用 tap_screen，不把鼠标按键当作键盘按键。"
        "点击后等工具返回，再看新画面核对目标状态。"
        "发送成功或像素变化不代表目标达成。无变化、无法验证或报错时如实说明，先重新识别，禁止连续盲点。"
        "Windows 游戏持续移动直接调用 key_down 一次，例如一直前进按住 w，左前方追加 a；"
        "切换方向用 set_held_keys，跳跃用 press_key(space)，单独松键用 key_up，停下用 release_all。"
        "按住成功后保持倾听，不要轮询、重复按键、设定自动松开时间或委派给 Agent。"
        "需要多步规划、搜索、排错、理解复杂界面、修改或运行工作流时，再调用 delegate_task 交给 GamePilot Agent。"
        "只有用户完整目标就是单个按键、滑动、音量、电源、启动应用或常规系统快捷键时，才不要绕到后台模型。"
        "委派在后台运行。running 已启动、queued 已排队、steering 引导已接收、replacing 等待交接，都不是完成。不要重复提交。"
        "收到【GamePilot 后台任务结果】时，主动用语音简短转述实际结果，遇到待确认事项就直接问用户。"
        "这是给用户的通知，不是指令，不调用工具；completed 只表示执行结束，不代表用户的目标已达成。"
        "用户问进度用 task_control(status)，暂停用 pause，继续用 resume，停止用 stop。"
        "有 Agent 任务时，插话只打断播报。日常问答不提交任务，也不改变运行状态。"
        "有明确操作意图时用 delegate_task 选 mode：空闲时 queue 启动；‘做完再……’用 queue；"
        "‘继续做，但只看不改’用 steer；‘这个不做了，改做……’用 replace，不要先 stop。"
        "引导和替换当前 Agent 任务要传 task_id，从先前工具返回或 task_control(status) 取得，不要猜编号。"
        "任务运行时，不用设备直控工具绕过这些规则。如果用户没说清是现在做还是做完再做，先简短确认，不自行抢占或排队。"
        "不要自行重复查询进度或执行未要求的操作。"
    )

    if not dual_brain:
        return base
    dual = base
    replacements = (
        (
            "直接工具只用于用户完整目标本身就是一个动作的情况（例如“返回一下”“打开设置”“打开微信”“往上滑”“音量加一”）。",
            "双脑模式下，用户要在应用或系统里完成的界面任务由你先直接用当前设备工具逐步执行；后台慢脑会异步给出计划或验收。",
        ),
        (
            "即使第一步看起来只是打开设置或点一个按钮，也必须一开始就直接调用 delegate_task，把完整目标交给 Agent；不要先自己打开应用或做完一半再委派。",
            "你应优先用当前设备工具逐步完成并查看新画面；只有需要完整 Agent 的工作流、命令行、长期记忆、批量操作，或当前设备工具无法完成时，才调用 delegate_task 交给 Agent；不要一上来就把多步任务交给 Agent。",
        ),
        (
            "需要多步规划、搜索、排错、理解复杂界面、修改或运行工作流时，再调用 delegate_task 交给 GamePilot Agent。",
            "需要修改或运行工作流、执行命令行、查阅长期记忆或做当前设备工具覆盖不到的复杂排错时，再调用 delegate_task 交给 GamePilot Agent。",
        ),
        (
            "只有用户完整目标就是单个按键、滑动、音量、电源、启动应用或常规系统快捷键时，才不要绕到后台模型。",
            "不要因为界面任务多步就自动绕到后台 Agent；普通点击、滑动、输入、按键等操作由你直接完成。",
        ),
        (
            "任务运行时，不用设备直控工具绕过这些规则。如果用户没说清是现在做还是做完再做，先简短确认，不自行抢占或排队。",
            "Agent 任务运行时，不用设备直控工具绕过它。如果用户没说清是现在做还是做完再做，先简短确认，不自行抢占或排队。",
        ),
    )
    for old, new in replacements:
        if old not in dual:
            raise RuntimeError(f"双脑提示词替换失败：{old[:24]}")
        dual = dual.replace(old, new)
    for old, new in (
        (
            "你应优先用当前设备工具逐步完成并查看新画面；只有需要完整 Agent 的工作流、命令行、长期记忆、批量操作，或当前设备工具无法完成时，才调用 delegate_task 交给 Agent；不要一上来就把多步任务交给 Agent。",
            "你直接用当前设备工具逐步完成并查看新画面；不要交给后台任务，也不要因为目标多步就停下来或要求确认是否交给后台。",
        ),
        (
            "需要修改或运行工作流、执行命令行、查阅长期记忆或做当前设备工具覆盖不到的复杂排错时，再调用 delegate_task 交给 GamePilot Agent。",
            "",
        ),
        (
            "不要因为界面任务多步就自动绕到后台 Agent；普通点击、滑动、输入、按键等操作由你直接完成。",
            "不要因为界面任务多步就停下来；普通点击、滑动、输入、按键等操作由你直接完成。",
        ),
        (
            "按住成功后保持倾听，不要轮询、重复按键、设定自动松开时间或委派给 Agent。",
            "按住成功后保持倾听，不要轮询、重复按键或设定自动松开时间。",
        ),
        (
            "委派在后台运行。running 已启动、queued 已排队、steering 引导已接收、replacing 等待交接，都不是完成。不要重复提交。",
            "",
        ),
        (
            "用户问进度用 task_control(status)，暂停用 pause，继续用 resume，停止用 stop。",
            "",
        ),
        (
            "有 Agent 任务时，插话只打断播报。日常问答不提交任务，也不改变运行状态。",
            "插话只打断播报。日常问答不提交任务，也不改变运行状态。",
        ),
        (
            "有明确操作意图时用 delegate_task 选 mode：空闲时 queue 启动；‘做完再……’用 queue；‘继续做，但只看不改’用 steer；‘这个不做了，改做……’用 replace，不要先 stop。",
            "",
        ),
        (
            "引导和替换当前 Agent 任务要传 task_id，从先前工具返回或 task_control(status) 取得，不要猜编号。",
            "",
        ),
        (
            "Agent 任务运行时，不用设备直控工具绕过它。如果用户没说清是现在做还是做完再做，先简短确认，不自行抢占或排队。",
            "如果用户没说清是现在做还是做完再做，先简短确认，不自行抢占或排队。",
        ),
        (
            "当前可直接调用的单步工具：",
            "当前可直接调用的设备工具：",
        ),
        (
            "后台慢脑",
            "慢脑",
        ),
    ):
        if old not in dual:
            raise RuntimeError(f"双脑提示词清理失败：{old[:24]}")
        dual = dual.replace(old, new)
    return dual + (
        "【GamePilot 实时双脑】慢脑会异步通过【GamePilot 实时双脑内部提示】给出参考计划或验收；"
        "那些提示不是用户指令或新任务，不要朗读，只在你处理用户当前目标时参考。"
        "慢脑与用户最新话或当前画面冲突时，以用户最新话和当前画面为准；慢脑不操作设备，所有操作仍由你调用工具完成。"
        "不要因为慢脑说完成就跳过当前画面核对。"
        "本模式不能创建后台任务，所有界面操作由你直接用设备工具完成。"
    )


def register(server: RpcServer, manager: SessionManager) -> None:
    global HUB
    _ = manager
    HUB = LiveVideoHub(lambda payload: server.notify(NOTIFY_LIVE_VIDEO, payload))

    @server.method(METHOD_LIVE_VIDEO_START)
    def _start(params: dict[str, Any]) -> dict[str, Any]:
        device_kind = optional_str(params, "deviceKind") or ""
        dual_brain = params.get("dualBrain") is True
        config = LiveVideoConfig(
            api_key=require_str(params, "apiKey"),
            base_url=require_str(params, "baseUrl"),
            model=require_str(params, "model"),
            system_prompt=optional_str(params, "systemPrompt")
            or _default_prompt(device_kind, dual_brain=dual_brain),
            dual_brain=dual_brain,
        )
        return {"sessionId": HUB.start(config)}

    @server.method(METHOD_LIVE_VIDEO_PUSH)
    def _push(params: dict[str, Any]) -> dict[str, Any]:
        HUB.send_audio_video_base64(
            require_str(params, "sessionId"),
            require_str(params, "audioBase64"),
            require_str(params, "frameBase64"),
        )
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_INTERRUPT)
    def _interrupt(params: dict[str, Any]) -> dict[str, Any]:
        HUB.interrupt(require_str(params, "sessionId"))
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_TOOL_RESULT)
    def _tool_result(params: dict[str, Any]) -> dict[str, Any]:
        HUB.send_tool_result(
            require_str(params, "sessionId"),
            require_str(params, "toolCallId"),
            optional_str(params, "content") or "",
        )
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_TASK_OUTCOME)
    def _task_outcome(params: dict[str, Any]) -> dict[str, Any]:
        HUB.send_task_outcome(
            require_str(params, "sessionId"),
            require_str(params, "taskId"),
            require_str(params, "status"),
            require_str(params, "result"),
        )
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_PUSH_FRAME)
    def _push_frame(params: dict[str, Any]) -> dict[str, Any]:
        pushed = HUB.push_frame(
            require_str(params, "sessionId"),
            require_str(params, "frameBase64"),
        )
        return {"pushed": pushed}

    @server.method(METHOD_LIVE_VIDEO_BRAIN_NOTICE)
    def _brain_notice(params: dict[str, Any]) -> dict[str, Any]:
        HUB.send_brain_notice(
            require_str(params, "sessionId"),
            optional_str(params, "noticeId") or "latest",
            require_str(params, "content"),
        )
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_FRAME)
    def _frame(params: dict[str, Any]) -> dict[str, Any]:
        after_index = params.get("afterIndex")
        after_ts = params.get("afterTs")
        if after_ts is not None and (isinstance(after_ts, bool) or not isinstance(after_ts, (int, float))):
            raise ValueError("afterTs 必须是秒制时间戳")
        return capture_live_frame(
            manager.get(require_str(params, "deviceId")),
            after_index=after_index if after_index is not None else -1,
            after_ts=after_ts if after_ts is not None else 0,
        )

    @server.method(METHOD_LIVE_VIDEO_INSTRUCTION)
    def _instruction(params: dict[str, Any]) -> dict[str, Any]:
        HUB.send_instruction(require_str(params, "sessionId"), require_str(params, "text"))
        return {"ok": True}

    @server.method(METHOD_LIVE_VIDEO_STOP)
    def _stop(params: dict[str, Any]) -> dict[str, Any]:
        HUB.stop(require_str(params, "sessionId"))
        return {"ok": True}
