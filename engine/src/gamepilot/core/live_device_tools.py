"""Direct ordinary-device tool definitions for realtime duplex sessions."""

from __future__ import annotations

from typing import Any

ANDROID_KEYS = (
    "back",
    "home",
    "recents",
    "menu",
    "volume_up",
    "volume_down",
    "volume_mute",
    "power",
)

WINDOWS_SHORTCUTS = (
    "show_desktop",
    "task_view",
    "switch_window",
    "close_window",
    "open_explorer",
    "open_run",
    "open_settings",
    "lock_screen",
    "search",
    "quick_settings",
    "clipboard",
    "task_manager",
    "screenshot",
    "copy",
    "paste",
    "cut",
    "undo",
    "select_all",
    "save",
)

IOS_KEYS = ("home", "lock", "volume_up", "volume_down", "mute", "siri")

MACOS_SHORTCUTS = (
    "spotlight",
    "switch_app",
    "close_window",
    "quit_app",
    "minimize",
    "hide_app",
    "new_window",
    "save",
    "find",
    "copy",
    "paste",
    "cut",
    "undo",
    "redo",
    "select_all",
    "lock_screen",
    "screenshot",
    "screenshot_area",
    "screenshot_options",
    "mission_control",
    "app_windows",
)

ANDROID_KEY_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "android_key",
        "description": (
            "Android 手机常用系统按键，直接执行：back 返回、home 主页、recents 最近任务、"
            "menu 菜单、volume_up 音量加、volume_down 音量减、volume_mute 静音、power 电源/锁屏。"
            "单步按键不要委派给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"key": {"type": "string", "enum": list(ANDROID_KEYS)}},
            "required": ["key"],
            "additionalProperties": False,
        },
    },
}

ANDROID_LAUNCH_APP_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "android_launch_app",
        "description": (
            "在 Android 设备上启动已安装的应用，直接执行。app 填应用名称（如 微信、相机、地图）或包名。"
            "仅当用户明确要求的就是“打开某个应用”时调用；如果用户要在应用或系统里继续操作"
            "（例如换壁纸/背景、改亮度、连 Wi-Fi、设铃声、找内容），不要调用本工具，直接调用 delegate_task 交给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"app": {"type": "string", "description": "应用名称或 Android 包名"}},
            "required": ["app"],
            "additionalProperties": False,
        },
    },
}

SWIPE_DIRECTION_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "swipe_direction",
        "description": (
            "按方向滑动当前画面：up 上滑、down 下滑、left 左滑、right 右滑，默认 260ms。"
            "适合返回手势、翻页、下拉通知栏等单步滑动；任意坐标滑动用 swipe_screen。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "direction": {"type": "string", "enum": ["up", "down", "left", "right"]},
                "durationMs": {"type": "number", "minimum": 80, "maximum": 2000},
            },
            "required": ["direction"],
            "additionalProperties": False,
        },
    },
}

WINDOWS_SHORTCUT_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "windows_shortcut",
        "description": (
            "发送 Windows 常用系统快捷指令，直接执行：show_desktop 显示桌面(Win+D)、"
            "task_view 任务视图(Win+Tab)、switch_window 切换窗口(Alt+Tab)、close_window 关闭窗口(Alt+F4)、"
            "open_explorer 资源管理器(Win+E)、open_run 运行(Win+R)、open_settings 设置(Win+I)、"
            "lock_screen 锁屏(Win+L)、search 搜索(Win+S)、quick_settings 快速设置(Win+A)、"
            "clipboard 剪贴板(Win+V)、task_manager 任务管理器(Ctrl+Shift+Esc)、"
            "screenshot 截图(Win+Shift+S)、copy 复制、paste 粘贴、cut 剪切、undo 撤销、"
            "select_all 全选、save 保存。其他组合键用 press_key。单步快捷键不要委派给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"action": {"type": "string", "enum": list(WINDOWS_SHORTCUTS)}},
            "required": ["action"],
            "additionalProperties": False,
        },
    },
}

IOS_KEY_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "ios_key",
        "description": (
            "iOS 设备硬件/系统按键，直接执行：home 主屏幕、lock 锁屏/电源、volume_up 音量加、"
            "volume_down 音量减、mute 静音、siri 唤醒 Siri。单步按键不要委派给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"key": {"type": "string", "enum": list(IOS_KEYS)}},
            "required": ["key"],
            "additionalProperties": False,
        },
    },
}

MACOS_SHORTCUT_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "macos_shortcut",
        "description": (
            "发送 macOS 常用系统快捷键，直接执行：spotlight 聚焦搜索(Cmd+Space)、switch_app 切换应用(Cmd+Tab)、"
            "close_window 关闭窗口(Cmd+W)、quit_app 退出应用(Cmd+Q)、minimize 最小化(Cmd+M)、"
            "hide_app 隐藏应用(Cmd+H)、new_window 新建窗口(Cmd+N)、save 保存(Cmd+S)、find 查找(Cmd+F)、"
            "copy/paste/cut/undo/redo/select_all、lock_screen 锁屏(Ctrl+Cmd+Q)、"
            "screenshot 全屏截图(Cmd+Shift+3)、screenshot_area 区域截图(Cmd+Shift+4)、"
            "screenshot_options 截图选项(Cmd+Shift+5)、mission_control 调度中心(Ctrl+Up)、"
            "app_windows 应用窗口(Ctrl+Down)。其他按键组合用 press_key。单步快捷键不要委派给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {"action": {"type": "string", "enum": list(MACOS_SHORTCUTS)}},
            "required": ["action"],
            "additionalProperties": False,
        },
    },
}

MOUSE_SCROLL_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "mouse_scroll",
        "description": (
            "在当前电脑窗口（Windows/macOS）滚动鼠标滚轮：direction 为 up 或 down，amount 为滚动格数（1-10，默认 3）。"
            "单步滚轮不要委派给 Agent。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "direction": {"type": "string", "enum": ["up", "down"]},
                "amount": {"type": "integer", "minimum": 1, "maximum": 10},
            },
            "required": ["direction"],
            "additionalProperties": False,
        },
    },
}

LIVE_DEVICE_TOOLS: list[dict[str, Any]] = [
    ANDROID_KEY_TOOL,
    ANDROID_LAUNCH_APP_TOOL,
    IOS_KEY_TOOL,
    SWIPE_DIRECTION_TOOL,
    WINDOWS_SHORTCUT_TOOL,
    MACOS_SHORTCUT_TOOL,
    MOUSE_SCROLL_TOOL,
]

DRAW_ON_SCREEN_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "draw_on_screen",
        "description": (
            "在屏幕覆盖层上圈出、划线或写文字标注，不点击也不改变目标界面；坐标是当前画面归一化 0..1"
            "（左上 0,0，右下 1,1）。pen/marker 传 points；circle 传 cx,cy,r；ellipse 传 cx,cy,rx,ry,angle；"
            "label 传 x,y,text；clear 清空全部标注（含用户手绘）。"
            "用户要求画出来、标出来、圈一下、写文字、标记画面上有什么时直接调用；"
            "可连续调用多次，最后用 say 告知并用 done 结束。"
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "shape": {"type": "string", "enum": ["pen", "marker", "circle", "ellipse", "label", "clear"]},
                "color": {"type": "string", "enum": ["red", "amber", "yellow", "green", "blue", "purple", "white", "black"]},
                "width": {"type": "number", "minimum": 1, "maximum": 40},
                "ttlMs": {"type": "integer", "minimum": 1000, "maximum": 20000},
                "text": {"type": "string", "maxLength": 80},
                "bg": {"type": "boolean"},
                "points": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 80,
                    "items": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "number", "minimum": 0, "maximum": 1}},
                },
                "x": {"type": "number", "minimum": 0, "maximum": 1},
                "y": {"type": "number", "minimum": 0, "maximum": 1},
                "cx": {"type": "number", "minimum": 0, "maximum": 1},
                "cy": {"type": "number", "minimum": 0, "maximum": 1},
                "r": {"type": "number", "minimum": 0, "maximum": 1},
                "rx": {"type": "number", "minimum": 0, "maximum": 1},
                "ry": {"type": "number", "minimum": 0, "maximum": 1},
                "angle": {"type": "number", "minimum": -360, "maximum": 360},
            },
            "required": ["shape"],
            "additionalProperties": False,
        },
    },
}
