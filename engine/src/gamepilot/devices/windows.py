"""Windows 本机窗口自动化：把"一个 PC 窗口"当成一台设备。

链路（与 `macos.py` 同构，上层不用认识平台）：

- 枚举：`EnumWindows` + 进程名/标题/类名（`window.list` 的窗口选择器用）—— 见 `win32_api.py`
- 抓图：`PrintWindow(PW_RENDERFULLCONTENT | PW_CLIENTONLY)` 优先 —— 只抓这个窗口的
  **客户区**，被别的窗口挡住也能抓；返回全黑时按序回退 `PrintWindow` 整窗裁剪、
  `BitBlt` 屏幕 DC、`BitBlt` 窗口 DC（要求窗口可见、未被遮挡）—— 见 `win32_capture.py`
- 输入：多种通道（URI 参数 `post=`），默认不碰真实鼠标/键盘
  - `post=message`（默认）：`PostMessage` 直投目标窗口，不移动指针、不切焦点；
  - `post=sync`：有超时的 `SendMessageTimeout`，同样不碰真实指针/焦点；
  - `post=global`：显式选择的 `SendInput` 系统级输入。点按前把目标窗口激活，坐标用
    `ClientToScreen` 换算成屏幕像素；手势结束把鼠标放回原处（`restoreCursor`）。
    这是**最可靠**的方式，但会抢鼠标/焦点。
    窗口消息通道不抢鼠标/焦点；部分游戏用 DirectInput / 原始输入，会忽略窗口消息。
- 坐标：对外一律归一化 `[0,1]`（相对**客户区**），像素换算只在本平台内发生。
- URI：`Windows:///?hwnd=<十进制>`；也支持 `?pid=` / `?title=` / `?exe=` / `?class=` 兜底。

已知限制（写进 docs/rpc.md，不静默失败）：

- 独占全屏（exclusive fullscreen）窗口抓不到 —— 游戏改窗口化/无边框；
- 以管理员运行的游戏要求 GamePilot 也以管理员运行（UIPI 会拦下普通权限的输入）；
- 最小化时只接受真实有效的窗口帧；没有画面时暂停采集，保留绑定，等窗口还原。

本模块保留 `WindowsWindowController`（连接/输入通道/前台后台策略/`touch/click/swipe/text/press/close`）
以及平台入口 `discover` / `window_list_payload`；Win32 底层、抓图后端、输入通道原语已拆到
`win32_api.py` / `win32_capture.py` / `win32_input.py`，原 `windows.py` 的公开名继续在本模块
re-export（历史 import 路径与测试 monkeypatch 点不变）。
"""

from __future__ import annotations

import contextlib
import ctypes
import logging
import sys
import threading
import time
from functools import partial
from typing import Any

import numpy as np

from ..core.action_exec import ActionCancelledError, play_swipe_path, play_tap
from ..core.bezier_trajectory import resolve_swipe_points
from . import win32_input, win32_uia
from .base import (
    KIND_WINDOWS,
    STATUS_DISCOVERED,
    Controller,
    DeviceInfo,
    Size,
    register,
)
from .capture_state import CapturePausedError
from .win32_agent_pointer import AgentPointer
from .win32_api import (
    _POINT,
    MIN_WINDOW_SIZE,
    MK_LBUTTON,
    MK_RBUTTON,
    MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MOVE,
    MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL,
    PW_CLIENTONLY,
    PW_RENDERFULLCONTENT,
    WM_CHAR,
    WM_LBUTTONDOWN,
    WM_LBUTTONUP,
    WM_MOUSEMOVE,
    WM_RBUTTONDOWN,
    WM_RBUTTONUP,
    WinWindow,
    _Api,
    _api,
    _window_info,
    client_point,
    filter_windows,
    focus_window,
    list_windows,
    parse_handle,
    pick_window,
    process_start_time,
    window_uri,
)
from .win32_capture import (
    BLACK_FRAME_THRESHOLD,
    _capture_printwindow,
    _capture_screen_region,
    _capture_window_dc,
    _crop_client,
    black_frame,
    wgc_available,
)
from .win32_capture import (
    _WgcGrabber as _WgcGrabber,
)
from .win32_held_keys import WindowsHeldKeys
from .win32_input import _utf16_units as _utf16_units

logger = logging.getLogger("gamepilot.devices.windows")

# 兼容名：`windows.PICKER_DEVICE_ID` 是设备发现入口用的固定 id。
PICKER_DEVICE_ID = "windows:picker"

# 键盘虚拟键码（与 Android / iOS / macOS 的按键名尽量统一）
WINDOW_KEYS: dict[str, int] = {
    "enter": 0x0D,
    "return": 0x0D,
    "tab": 0x09,
    "space": 0x20,
    "backspace": 0x08,
    "delete": 0x2E,
    "escape": 0x1B,
    "esc": 0x1B,
    "left": 0x25,
    "up": 0x26,
    "right": 0x27,
    "down": 0x28,
    "home": 0x24,
    "end": 0x23,
    "pageup": 0x21,
    "pagedown": 0x22,
    "insert": 0x2D,
    "capslock": 0x14,
    "shift": 0x10,
    "lshift": 0xA0,
    "rshift": 0xA1,
    "ctrl": 0x11,
    "control": 0x11,
    "lctrl": 0xA2,
    "rctrl": 0xA3,
    "alt": 0x12,
    "lalt": 0xA4,
    "ralt": 0xA5,
    "win": 0x5B,
    "windows": 0x5B,
    "meta": 0x5B,
    "super": 0x5B,
    "cmd": 0x5B,
    "command": 0x5B,
    "lwin": 0x5B,
    "rwin": 0x5C,
    "menu": 0x5D,
    "printscreen": 0x2C,
    "pause": 0x13,
    "del": 0x2E,
    "plus": 0xBB,
    "equal": 0xBB,
    "=": 0xBB,
    "minus": 0xBD,
    "-": 0xBD,
    "comma": 0xBC,
    ",": 0xBC,
    "period": 0xBE,
    ".": 0xBE,
    "slash": 0xBF,
    "/": 0xBF,
    "backquote": 0xC0,
    "grave": 0xC0,
    "`": 0xC0,
    "lbracket": 0xDB,
    "[": 0xDB,
    "backslash": 0xDC,
    "\\": 0xDC,
    "rbracket": 0xDD,
    "]": 0xDD,
    "semicolon": 0xBA,
    ";": 0xBA,
    "quote": 0xDE,
    "'": 0xDE,
    # 字母 / 数字（游戏里最常用：WASD、数字键）。press() 会先把名字转小写
    **{chr(code).lower(): code for code in range(ord("A"), ord("Z") + 1)},
    **{str(number): 0x30 + number for number in range(10)},
    "numpad0": 0x60,
    "numpad1": 0x61,
    "numpad2": 0x62,
    "numpad3": 0x63,
    "numpad4": 0x64,
    "numpad5": 0x65,
    "numpad6": 0x66,
    "numpad7": 0x67,
    "numpad8": 0x68,
    "numpad9": 0x69,
    "add": 0x6B,
    "subtract": 0x6D,
    "multiply": 0x6A,
    "divide": 0x6F,
    "decimal": 0x6E,
    **{f"f{index}": 0x6F + index for index in range(1, 13)},
}
# 上面 f1 从 0x70 开始，f1=0x70 … f12=0x7B；f10 会撞上 divide=0x6F 的边界，显式覆盖更稳
WINDOW_KEYS.update({f"f{index}": 0x6F + index for index in range(1, 13)})


def window_keycode(name: str) -> int | None:
    """Resolve a human key name, DOM code, or virtual-key alias."""
    raw = name.strip().lower()
    if raw in WINDOW_KEYS:
        return WINDOW_KEYS[raw]
    if len(raw) == 4 and raw.startswith("key") and raw[-1].isalpha():
        return WINDOW_KEYS.get(raw[-1])
    if len(raw) == 6 and raw.startswith("digit") and raw[-1].isdigit():
        return WINDOW_KEYS.get(raw[-1])
    aliases = {
        "arrowup": "up",
        "arrowdown": "down",
        "arrowleft": "left",
        "arrowright": "right",
        "bracketleft": "[",
        "bracketright": "]",
        "backquote": "`",
    }
    target = aliases.get(raw)
    return WINDOW_KEYS.get(target) if target is not None else None


def available() -> bool:
    """本平台能不能做 Windows 窗口自动化。"""
    return sys.platform == "win32"


def discover() -> list[DeviceInfo]:
    """设备列表里的「本机窗口（Windows）」入口；具体窗口由界面上的选择器给。"""
    if not available():
        return []
    count = len(list_windows(include_own=False))
    note = f"{count} 个可选窗口" if count else "没有可选窗口"
    return [
        DeviceInfo(
            id=PICKER_DEVICE_ID,
            uri="Windows:///?hwnd=0",
            name=f"本机窗口（Windows）· {note}",
            kind=KIND_WINDOWS,
            status=STATUS_DISCOVERED,
            serial="windows",
            model="Windows 窗口自动化",
        )
    ]


def window_list_payload(include_own: bool = False) -> dict[str, Any]:
    """`window.list` 的 Windows 分支（界面直接拿 `uri`/`deviceId` 连接）。"""
    if not available():
        return {
            "platform": sys.platform,
            "allowed": False,
            "note": "Windows 窗口自动化只在 Windows 上可用",
            "windows": [],
        }
    windows = list_windows(include_own=include_own)
    note = f"{len(windows)} 个可选窗口" if windows else "没有可选窗口（先打开游戏窗口，再点刷新）"
    return {
        "platform": "win32",
        "allowed": True,
        "note": note,
        "windows": [window.to_dict() for window in windows],
    }


# ---------- 控制器 ----------


@register
class WindowsWindowController(Controller):
    supports_mouse_buttons = True
    supports_scroll = True
    """URI：``Windows:///?hwnd=<十进制>``，也支持 ``?pid=`` / ``?title=`` / ``?exe=`` / ``?class=``。"""

    scheme = "Windows"
    kind = "windows"
    supports_input_cancellation = True
    description = "Windows 本机窗口（按窗口句柄抓图 + SendInput/PostMessage 控制）"

    def __init__(
        self,
        device_id: str = "",
        hwnd: str | int = "",
        pid: str | int = "",
        title: str = "",
        exe: str = "",
        class_name: str = "",
        post: str = "message",
        capture: str = "auto",
        activate: bool = True,
        restore_cursor: bool = True,
        cursor: bool = False,
        strategy: str = "classic",
        secure_guard: bool = True,
        **options: Any,
    ) -> None:
        super().__init__(device_id or f"windows:{hwnd or pid or title}", **options)
        self.hwnd_ref = parse_handle(hwnd)
        try:
            self.pid_ref = int(pid) if pid not in (None, "") else 0
        except (TypeError, ValueError):
            self.pid_ref = 0
        self.title_ref = str(title or "").strip()
        self.exe_ref = str(exe or "").strip()
        # URI 里 `?class=...` 会落到 **options（class 不是合法 Python 形参名）
        self.class_ref = str(class_name or options.pop("class", "") or "").strip()
        options.pop("class", None)
        post_value = str(post).lower()
        self.post = post_value if post_value in ("message", "sync", "hybrid", "global") else "message"
        self.capture = (
            str(capture).lower() if str(capture).lower() in ("auto", "wgc", "printwindow", "screen") else "auto"
        )
        self.activate = bool(activate)
        self.restore_cursor = bool(restore_cursor)
        self.agent_pointer = AgentPointer()
        self.held_keys = WindowsHeldKeys(self, window_keycode)
        self.agent_cancel: threading.Event | None = None
        # strategy="uia"：桌面应用模式，点击/输入优先走 UI Automation 语义操作；
        # 默认 classic 保持游戏窗口的坐标输入行为不变。
        self.strategy = "uia" if str(strategy).lower() == "uia" else "classic"
        # 桌面应用策略不能停留在 SendMessage：Explorer/WinUI/Electron 常忽略投递消息。
        # 保留 UIA 优先，未命中时由 hybrid 临时激活窗口使用真实输入并在动作后还原焦点。
        if self.strategy == "uia" and self.post in ("message", "sync"):
            self.post = "hybrid"
        self.secure_guard = bool(secure_guard)
        # 后台消息模式下的"光标跟随"：部分游戏/Slate UI 用系统光标位置（而不是消息里的
        # lParam）算点击落点。打开它会在手势期间临时把指针放到目标点、抬手后放回原处，
        # 但**不激活、不抢焦点** —— 是纯消息模式失败时的中间档。
        self.cursor_follow = bool(cursor)
        self.channel = "win32"
        self.link_note = ""
        self._target: WinWindow | None = None
        # 绑定时的进程身份：窗口句柄被系统复用（同 hwnd 换了一个进程/进程重启）时拒绝继续。
        self._target_pid = 0
        self._target_start_time: int | None = None
        self._last_frame: np.ndarray | None = None
        self.capture_method = ""
        self._wgc: _WgcGrabber | None = None
        self._wgc_attempted_while_minimized = False
        self._cursor_origin: tuple[int, int] | None = None
        self._gesture_active = False
        self._gesture_button = "left"
        #: 兼容模式（hybrid）：动作前抢焦点、动作后还原给原来的前台窗口
        self._previous_foreground = 0

    # ---------- 生命周期 ----------

    def connect(self) -> None:
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        window = self._resolve_window(api)
        if window is None:
            raise RuntimeError(self._resolve_error())
        if not window.minimized and (window.client_width <= 0 or window.client_height <= 0):
            raise RuntimeError(
                f"窗口「{window.label}」的客户区是 0×0，抓不到画面"
                "（窗口可能刚启动；等画面出来后再连接）"
            )
        self._target = window
        self._target_pid = window.pid
        self._target_start_time = process_start_time(api, window.pid)
        self._last_frame = None
        self.capture_method = ""
        # 仍可绑定，采集线程会在窗口还原后交付首帧。
        with contextlib.suppress(CapturePausedError):
            self._last_frame = self._capture(api)
        self._connected = True
        if self.post == "global":
            mode = "前台 SendInput"
        elif self.post == "hybrid":
            mode = "兼容（动作时临时激活，做完还原焦点）"
        elif self.post == "sync":
            mode = "后台同步 SendMessage" + ("+光标" if self.cursor_follow else "")
        else:
            mode = "后台 PostMessage" + ("+光标" if self.cursor_follow else "")
        protected = " · 目标进程权限更高（建议以管理员运行 GamePilot）" if window.protected else ""
        width, height = self.resolution
        geometry = f"（{width}×{height} 客户区）" if width and height else ""
        capture_note = f" · 抓图={self.capture_method}" if self.capture_method else ""
        self.link_note = (
            f"{window.process or '未知进程'} · {window.title or '（无标题）'}"
            f"{geometry} · 输入={mode}"
            f"{'（UIA）' if self.strategy == 'uia' else ''}{capture_note}{protected}"
        )
        logger.info("Windows 窗口已绑定: %s", self.link_note)

    def _resolve_window(self, api: _Api) -> WinWindow | None:
        # 显式句柄：不过滤（最小化/无标题也允许绑定，连上后再报画面问题）
        if self.hwnd_ref:
            return _window_info(self.hwnd_ref, api)
        candidates = list_windows(include_own=True)
        if self.pid_ref:
            for item in candidates:
                if item.pid == self.pid_ref:
                    return item
        if self.title_ref:
            needle = self.title_ref.lower()
            for item in candidates:
                if needle in item.title.lower():
                    return item
        if self.exe_ref:
            needle = self.exe_ref.lower()
            for item in candidates:
                if needle in item.process.lower():
                    return item
        if self.class_ref:
            needle = self.class_ref.lower()
            for item in candidates:
                if needle in item.class_name.lower():
                    return item
        return None

    def _resolve_error(self) -> str:
        hints = "、".join(
            part
            for part in (
                f"句柄 {self.hwnd_ref}" if self.hwnd_ref else "",
                f"pid {self.pid_ref}" if self.pid_ref else "",
                f"标题包含「{self.title_ref}」" if self.title_ref else "",
                f"进程「{self.exe_ref}」" if self.exe_ref else "",
                f"类名「{self.class_ref}」" if self.class_ref else "",
            )
            if part
        )
        return (
            f"没找到目标窗口（{hints or '没有给任何窗口标识'}）。"
            "窗口可能已关闭或改了标题 —— 在设备弹层「本机窗口」里刷新后重新绑定一个窗口，"
            "或用 `Windows:///?hwnd=<句柄>` 直接指定"
        )

    @property
    def display_name(self) -> str:
        return self._target.label if self._target is not None else ""

    @property
    def resolution(self) -> Size:
        if self._last_frame is not None:
            return (int(self._last_frame.shape[1]), int(self._last_frame.shape[0]))
        if self._target is not None and not self._target.minimized:
            return self._target.client_size
        return (0, 0)

    @property
    def preferred_fps(self) -> float:
        """WGC 单帧约 3ms，引擎循环别被默认 8fps 卡住；界面仍按 device.stream 取帧。"""
        return 20.0

    @property
    def link_fps(self) -> float:
        return 0.0

    # ---------- 抓图 ----------

    def target_screen_rect(self) -> tuple[float, float, float, float] | None:
        """Client-area rect in physical desktop pixels (the captured frame's coordinate space)."""
        target = self._target
        if target is None or target.minimized:
            return None
        return (float(target.client_left), float(target.client_top), float(target.client_width), float(target.client_height))

    def _refresh_target(self, api: _Api) -> WinWindow:
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        info = _window_info(self._target.hwnd, api)
        if info is None:
            raise RuntimeError(f"目标窗口已关闭（#0x{self._target.hwnd:X}）；重新在设备弹层里绑定一个窗口再连接")
        if self._target_pid and info.pid != self._target_pid:
            raise RuntimeError(
                f"目标窗口句柄 #0x{info.hwnd:X} 已被其他进程复用"
                f"（pid {self._target_pid} → {info.pid}）；重新在设备弹层里绑定窗口再连接"
            )
        if self._target_start_time is not None:
            current = process_start_time(api, info.pid)
            if current is None or current != self._target_start_time:
                raise RuntimeError(
                    f"目标进程已重启或退出（pid {info.pid}）；重新在设备弹层里绑定窗口再连接"
                )
        self._target = info
        return info

    def _capture(self, api: _Api) -> np.ndarray:
        window = self._target
        if window is None:
            raise RuntimeError("窗口控制器未连接")
        width, height = window.client_size
        # 1) 官方 WGC 优先：GPU 窗口/被遮挡窗口都能抓，帧率也更高
        # 已运行的 WGC 在最小化时保留，先尝试接收真实窗口帧，再决定是否暂停。
        if self.capture in ("auto", "wgc"):
            if not window.minimized:
                self._wgc_attempted_while_minimized = False
            if self._wgc is None and not self._wgc_attempted_while_minimized and wgc_available():
                self._wgc_attempted_while_minimized = window.minimized
                grabber = _WgcGrabber(window)
                if grabber.start():
                    self._wgc = grabber
                    logger.info("Windows 窗口抓图通道: WGC（%s）", window.label)
                elif self.capture == "wgc" and not window.minimized:
                    raise RuntimeError("WGC 启动失败：目标窗口可能已关闭，或缺少 windows-capture 组件")
            if self._wgc is not None:
                self._wgc.update_window(window)
                wgc_frame, error = self._wgc.latest(0.6 if self._last_frame is None and not window.minimized else 0.05)
                if wgc_frame is not None and not black_frame(wgc_frame):
                    if self.capture_method != "wgc":
                        logger.info("Windows 窗口抓图方式: wgc（%s）", window.label)
                        self.capture_method = "wgc"
                    return wgc_frame
                if error is not None:
                    logger.warning("WGC 抓图失败，回退 PrintWindow/BitBlt: %s", error)
                    self._wgc.close()
                    self._wgc = None
                if self.capture == "wgc" and not window.minimized:
                    raise RuntimeError(f"WGC 抓图失败：{error or '0.6s 内没有收到帧'}")

        if window.minimized and (min(width, height) <= 1 or self.capture in ("wgc", "screen")):
            raise CapturePausedError("目标窗口已最小化")

        attempts: list[tuple[str, Any]] = []
        if self.capture in ("auto", "printwindow"):
            attempts.append(
                (
                    "printwindow",
                    lambda: _capture_printwindow(api, window.hwnd, width, height, PW_CLIENTONLY | PW_RENDERFULLCONTENT),
                )
            )
            attempts.append(
                ("printwindow", lambda: _capture_printwindow(api, window.hwnd, width, height, PW_CLIENTONLY))
            )
            attempts.append(("printwindow-full", lambda: self._capture_full(api, window)))
        if self.capture in ("auto", "screen") and not window.minimized:
            attempts.append(
                (
                    "screen",
                    lambda: _capture_screen_region(api, window.client_left, window.client_top, width, height),
                )
            )
            attempts.append(("window-dc", lambda: _capture_window_dc(api, window.hwnd, width, height)))
        if not attempts:
            raise RuntimeError(f"抓图方式不可用: capture={self.capture}（可选 auto / wgc / printwindow / screen）")

        # 上次成功的方式优先（自动模式下不同方式之间来回切会让识别抖动）
        if self.capture_method:
            attempts.sort(key=lambda item: 0 if item[0] == self.capture_method else 1)

        last_error = ""
        for name, attempt in attempts:
            image: np.ndarray | None
            try:
                image = attempt()
            except Exception as exc:
                last_error = f"{name}: {type(exc).__name__}: {exc}"
                continue
            if image is None:
                last_error = f"{name}: 返回空画面"
                continue
            if black_frame(image):
                last_error = f"{name}: 抓到全黑画面"
                continue
            if self.capture_method != name:
                logger.info("Windows 窗口抓图方式: %s（%s）", name, window.label)
                self.capture_method = name
            return image
        if window.minimized:
            raise CapturePausedError("目标窗口已最小化")
        raise RuntimeError(self._capture_error(window, last_error))

    def _capture_full(self, api: _Api, window: WinWindow) -> np.ndarray | None:
        image = _capture_printwindow(api, window.hwnd, window.width, window.height, PW_RENDERFULLCONTENT)
        if image is None:
            return None
        return _crop_client(window, image)

    def _capture_error(self, window: WinWindow, last_error: str) -> str:
        hints = []
        if window.minimized:
            hints.append("目标窗口已最小化：先还原窗口（PrintWindow 对最小化窗口经常是黑屏）")
        hints.append("独占全屏（exclusive fullscreen）抓不到：把游戏改成「窗口化 / 无边框窗口」")
        hints.append("目标以管理员运行而 GamePilot 不是：用管理员身份运行 GamePilot（UIPI 会拦下输入）")
        if self.capture == "printwindow":
            hints.append("可以试 capture=screen（要求窗口可见、未被遮挡）")
        if self.capture == "wgc":
            hints.append("WGC 需要 Windows 10 1903+ 和 windows-capture；也可以 capture=auto 自动回退")
        return f"抓不到窗口画面（{last_error}）。排查建议：\n- " + "\n- ".join(hints)

    def screenshot(self) -> np.ndarray:
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        self._refresh_target(api)
        frame = self._capture(api)
        self._last_frame = frame
        return frame

    def to_dict(self) -> dict[str, Any]:
        data = super().to_dict()
        data.update(
            {
                "channel": self.channel,
                "linkNote": self.link_note,
                "window": self._target.to_dict() if self._target else None,
                "post": self.post,
                "cursorFollow": self.cursor_follow,
                "capture": self.capture_method or self.capture,
                "activate": self.activate,
                "restoreCursor": self.restore_cursor,
                "strategy": self.strategy,
                "secureGuard": self.secure_guard,
            }
        )
        return data

    # ---------- 输入 ----------

    def ui_snapshot(self, *, max_elements: int = 100) -> list[dict[str, Any]]:
        """Read-only UIA control snapshot for agent grounding; works in every input mode."""
        api = _api()
        if api is None:
            raise RuntimeError("Windows UIA 只在 Windows 上可用")
        window = self._refresh_target(api)
        return win32_uia.snapshot_elements(
            window.hwnd,
            origin_x=float(window.client_left),
            origin_y=float(window.client_top),
            width=float(window.client_width),
            height=float(window.client_height),
            max_elements=max_elements,
        )

    def _is_foreground(self, api: _Api, hwnd: int) -> bool:
        return win32_input.is_foreground(api, hwnd)

    def _ensure_foreground(self, api: _Api) -> None:
        if self._target is not None:
            win32_input.ensure_foreground(api, self._target, activate=self.activate)

    def _screen_abs(self, api: _Api, screen_x: int, screen_y: int) -> tuple[int, int]:
        return win32_input.screen_abs(api, screen_x, screen_y)

    def _send_global(
        self,
        api: _Api,
        flags: int,
        screen: tuple[int, int] | None = None,
        *,
        mouse_data: int = 0,
    ) -> None:
        win32_input.send_global(api, flags, screen, mouse_data=mouse_data)

    def _send_key_global(self, api: _Api, vk: int, up: bool) -> None:
        win32_input.send_key_global(api, vk, up)

    def _deliver_message(
        self, api: _Api, hwnd: int, message: int, wparam: int, lparam: int, *, post: str | None = None
    ) -> None:
        win32_input.deliver_message(api, hwnd, message, wparam, lparam, post=post or self.post)

    def _send_mouse_message(
        self,
        api: _Api,
        message: int,
        screen_x: int,
        screen_y: int,
        wparam: int = 0,
        *,
        post: str | None = None,
    ) -> None:
        """把鼠标消息投给屏幕点下**真正接收输入的子窗口**（坐标换算成该窗口客户区）。"""
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        win32_input.send_mouse_message(
            api, self._target.hwnd, message, screen_x, screen_y, wparam, post=post or self.post
        )

    def _post_key_message(self, api: _Api, vk: int, up: bool, *, post: str | None = None) -> None:
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        win32_input.post_key_message(api, self._key_window(api), vk, up, post=post or self.post)

    def _key_window(self, api: _Api) -> int:
        """后台按键/文本投给目标窗口所在线程当前接收键盘输入的控件。

        很多应用（浏览器/Electron/编辑器）的键盘焦点在子窗口上，直接投给顶层 hwnd 会被丢掉。
        """
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        return (
            focus_window(
                api,
                self._target.hwnd,
                pid=self._target_pid or self._target.pid,
                start_time=self._target_start_time,
            )
            or self._target.hwnd
        )

    def semantic_click(
        self,
        x: float,
        y: float,
        duration: float = 0.05,
        path: list[tuple[float, float]] | None = None,
    ) -> bool:
        """桌面应用模式：点坐标命中的 UIA 元素（Invoke/Toggle/Select/Expand/Focus）。

        长按（>0.5s）不做语义点击，避免把按住手势变成一次触发；找不到可操作元素返回 False。
        """
        _ = path
        if self.strategy != "uia" or duration > 0.5:
            return False
        api = _api()
        if api is None:
            return False
        window = self._refresh_target(api)
        px, py = client_point(window, x, y)
        return win32_uia.click_point(
            window.hwnd,
            screen_x=window.client_left + px,
            screen_y=window.client_top + py,
        )

    def click(
        self,
        x: float,
        y: float,
        duration: float = 0.05,
        path: list[tuple[float, float]] | None = None,
        *,
        cancel_event: threading.Event | None = None,
        button: str = "left",
    ) -> None:
        # 手动和 AI 使用同一连接策略。取消只负责打断等待，不改变输入通道。
        if button not in ("left", "right"):
            raise ValueError(f"Windows 仅支持 left/right 点击，收到: {button}")
        touch = self.touch
        if cancel_event is not None and self.post == "global":
            touch = partial(self.touch, landing_cancel=cancel_event)
        if button == "right":
            touch("down", x, y, button="right")
            try:
                if cancel_event is None:
                    time.sleep(0.02)
                elif cancel_event.wait(0.02):
                    raise ActionCancelledError("设备动作已取消")
            finally:
                self.touch("up", x, y, button="right")
            return
        if self.semantic_click(x, y, duration, path):
            return
        play_tap(touch, (x, y), duration, path, cancel_event=cancel_event)

    def screen_point(self, x: float, y: float) -> dict[str, float]:
        """Map normalized client coordinates to desktop physical pixels without input."""
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        window = self._refresh_target(api)
        px, py = client_point(window, x, y)
        return {"x": window.client_left + px, "y": window.client_top + py}

    def swipe(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration: float = 0.3,
        path: list[tuple[float, float]] | None = None,
        *,
        cancel_event: threading.Event | None = None,
    ) -> None:
        points = resolve_swipe_points((x1, y1), (x2, y2), duration, path)
        play_swipe_path(self.touch, points, duration, cancel_event=cancel_event)

    def touch(
        self, phase: str, x: float, y: float, *, button: str = "left",
        landing_cancel: threading.Event | None = None,
    ) -> None:
        """实时触控：down/move/up。全局模式在 down 激活窗口、在 up 把指针放回原处。"""
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        if phase not in ("down", "move", "up"):
            raise ValueError(f"phase 必须是 down/move/up，收到: {phase}")
        if button not in ("left", "right"):
            raise ValueError(f"Windows 仅支持 left/right 点击，收到: {button}")
        right = button == "right"
        down_message = WM_RBUTTONDOWN if right else WM_LBUTTONDOWN
        up_message = WM_RBUTTONUP if right else WM_LBUTTONUP
        button_mask = MK_RBUTTON if right else MK_LBUTTON
        down_flag = MOUSEEVENTF_RIGHTDOWN if right else MOUSEEVENTF_LEFTDOWN
        if phase != "down" and not self._gesture_active:
            # 激活失败时 play_tap 的 finally 仍会调 up，不能误松开用户的真实左键。
            return
        if self.post in ("message", "sync"):
            window = self._refresh_target(api)
            px, py = client_point(window, x, y)
            screen = (window.client_left + px, window.client_top + py)
            if self.cursor_follow:
                if phase == "down":
                    self._save_cursor(api)
                if phase != "up":
                    api.user32.SetCursorPos(*screen)
            try:
                if phase == "down":
                    self._send_mouse_message(api, WM_MOUSEMOVE, *screen)
                    self._send_mouse_message(api, down_message, *screen, button_mask)
                    self._gesture_active = True
                    self._gesture_button = button
                elif phase == "move":
                    self._send_mouse_message(api, WM_MOUSEMOVE, *screen, button_mask)
                else:
                    self._send_mouse_message(api, up_message, *screen)
            finally:
                if phase == "up" or (phase == "down" and not self._gesture_active):
                    self._gesture_active = False
                    if self.cursor_follow:
                        self._restore_cursor(api)
            return

        # 系统按下后，即使窗口被关掉或切走也必须能松开，不能在 up 前重新激活。
        if phase == "up":
            self._send_global(api, MOUSEEVENTF_RIGHTUP if self._gesture_button == "right" else MOUSEEVENTF_LEFTUP)
            self._gesture_active = False
            if self.post == "hybrid":
                time.sleep(0.06)
            self._finish_global_gesture(api)
            return

        window = self._refresh_target(api)
        if phase == "down" and self.post == "hybrid":
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
        try:
            if phase == "down":
                self._ensure_foreground(api)
                # 激活可还原最小化窗口并改变客户区位置，使用激活后的几何信息。
                window = self._refresh_target(api)
                if self.restore_cursor and not (self.post == "global" and self.agent_pointer.owner and self.agent_cancel):
                    self._save_cursor(api)
            if not self._is_foreground(api, window.hwnd) or window.minimized:
                raise RuntimeError("目标不在前台，已停止鼠标操作")
            px, py = client_point(window, x, y)
            screen = (window.client_left + px, window.client_top + py)
            managed = self.post == "global" and self.agent_pointer.owner and self.agent_cancel is not None
            if managed and phase == "down" and self.agent_cancel is not None:
                self.agent_pointer.move(api, window.hwnd, screen, self.agent_cancel)
            else:
                self._send_global(api, MOUSEEVENTF_MOVE, screen)
                if managed:
                    self.agent_pointer.remember_landing(api)
            if phase == "down":
                if landing_cancel is not None:
                    # 留出一帧让前台应用处理移动；在按下前仍可安全取消。
                    if landing_cancel.wait(0.02):
                        raise ActionCancelledError("设备动作已取消")
                    win32_input.confirm_mouse_landing(api, window.hwnd, screen)
                    if managed:
                        self.agent_pointer.remember_landing(api)
                if self.agent_cancel is not None and self.agent_cancel.is_set():
                    raise ActionCancelledError("鼠标操作已取消")
                self._send_global(api, down_flag)
                self._gesture_active = True
                self._gesture_button = button
        except BaseException:
            if phase == "down":
                self._finish_global_gesture(api)
            raise

    def _save_cursor(self, api: _Api) -> None:
        point = _POINT()
        if api.user32.GetCursorPos(ctypes.byref(point)):
            self._cursor_origin = (int(point.x), int(point.y))

    def end_agent_pointer(self, owner: str) -> None:
        self.agent_pointer.finish(_api() if self.restore_cursor else None, owner)

    def abandon_agent_pointer(self) -> str | None:
        self.held_keys.abandon_focus()
        owner = self.agent_pointer.abandon()
        if owner:
            self._cursor_origin = None
            self._previous_foreground = 0
        return owner

    def _finish_global_gesture(self, api: _Api) -> None:
        self._restore_cursor(api)
        if self.post == "hybrid":
            self._restore_previous_focus(api)

    def _restore_previous_focus(self, api: _Api) -> None:
        """兼容模式收尾：把前台还给动作前的窗口（失败只记 debug，不打断自动化）。"""
        previous = self._previous_foreground
        self._previous_foreground = 0
        target_hwnd = self._target.hwnd if self._target is not None else 0
        win32_input.restore_previous_focus(api, previous, target_hwnd)

    def _restore_cursor(self, api: _Api) -> None:
        win32_input.restore_cursor(api, self._cursor_origin)
        self._cursor_origin = None

    def update_held_keys(self, op: str, keys: list[str], event: threading.Event) -> list[str]:
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        return self.held_keys.update(api, op, keys, event)

    def press(self, name: str, *, cancel_event: threading.Event | None = None) -> None:
        """单键或 Windows 组合键（如 Ctrl+Shift+N）：按下和释放始终用同一条通道。"""
        raw = name.strip().lower()
        if raw == "+":
            parts = ["plus"]
        elif raw.endswith("++"):
            parts = [part.strip() for part in raw[:-2].split("+") if part.strip()] + ["plus"]
        else:
            parts = [part.strip() for part in raw.split("+") if part.strip()]
        unknown = [part for part in parts if window_keycode(part) is None]
        if not parts or unknown:
            raise ValueError(f"Windows 不支持的按键: {name}（支持: {', '.join(sorted(WINDOW_KEYS))}）")
        keys = [int(window_keycode(part)) for part in parts]
        self.held_keys.check_overlap(keys)
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        self._refresh_target(api)
        system_shortcut = any(vk in (0x5B, 0x5C) for vk in keys)
        background = self.post in ("sync", "message") and not system_shortcut
        send = self._post_key_message if background else self._send_key_global
        restore_focus = self.post == "hybrid" and not system_shortcut
        if restore_focus:
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
        try:
            if not background and not system_shortcut:
                self._ensure_foreground(api)
            if cancel_event is not None and cancel_event.is_set():
                raise ActionCancelledError("设备动作已取消")
            pressed: list[int] = []
            try:
                for vk in keys[:-1]:
                    send(api, vk, up=False)
                    pressed.append(vk)
                send(api, keys[-1], up=False)
                pressed.append(keys[-1])
                if cancel_event is None:
                    time.sleep(0.02)
                elif cancel_event.wait(0.02):
                    raise ActionCancelledError("设备动作已取消")
            finally:
                while pressed:
                    send(api, pressed.pop(), up=True)
            if restore_focus:
                time.sleep(0.06)
        finally:
            if restore_focus:
                self._restore_previous_focus(api)

    def scroll(
        self,
        x: float,
        y: float,
        delta_x: float = 0,
        delta_y: float = 0,
        *,
        cancel_event: threading.Event | None = None,
    ) -> None:
        """Vertical mouse wheel at a normalized window point; positive delta_y scrolls up."""
        if abs(delta_x) > 1e-6:
            raise ValueError("Windows 目前只支持垂直滚轮")
        notches = round(delta_y)
        if notches == 0:
            return
        notches = max(-10, min(10, notches))
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        window = self._refresh_target(api)
        px, py = client_point(window, x, y)
        screen = (window.client_left + px, window.client_top + py)
        wheel = notches * 120
        if self.post in ("message", "sync"):
            win32_input.send_wheel_message(api, window.hwnd, screen[0], screen[1], wheel, post=self.post)
            return
        if cancel_event is not None and cancel_event.is_set():
            raise ActionCancelledError("设备动作已取消")
        restore_focus = self.post == "hybrid"
        if restore_focus:
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
        try:
            if not self._is_foreground(api, window.hwnd):
                self._ensure_foreground(api)
                window = self._refresh_target(api)
            if self.restore_cursor:
                self._save_cursor(api)
            self._send_global(api, MOUSEEVENTF_MOVE, screen)
            self._send_global(api, MOUSEEVENTF_WHEEL, mouse_data=wheel)
            if cancel_event is None:
                time.sleep(0.02)
            elif cancel_event.wait(0.02):
                raise ActionCancelledError("设备动作已取消")
        finally:
            if self.restore_cursor:
                self._restore_cursor(api)
            if restore_focus:
                self._restore_previous_focus(api)

    def keyboard(
        self,
        events: list[dict[str, Any]],
        *,
        cancel_event: threading.Event | None = None,
    ) -> None:
        """Send a timed, generic key down/up sequence without hard-coded shortcuts."""
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        self._refresh_target(api)
        planned: list[tuple[int, str, int]] = []
        for index, event in enumerate(events):
            phase = str(event.get("phase") or "")
            if phase not in ("down", "up"):
                raise ValueError(f"键盘事件 {index} 的 phase 必须是 down/up")
            if "key" in event:
                keycode = window_keycode(str(event["key"]))
                if keycode is None:
                    raise ValueError(f"Windows 不支持的按键: {event['key']}")
            else:
                keycode = int(event.get("keycode") or 0)
            planned.append((int(event["atMs"]), phase, keycode))

        self.held_keys.check_overlap(keycode for _, _, keycode in planned)
        uses_win = any(keycode in (0x5B, 0x5C) for _, _, keycode in planned)
        background = self.post in ("sync", "message") and not uses_win
        send = self._post_key_message if background else self._send_key_global
        restore_focus = self.post == "hybrid" and not uses_win
        if restore_focus:
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
        pressed: list[int] = []
        active: set[int] = set()
        started = time.monotonic()
        try:
            if not background and not uses_win:
                self._ensure_foreground(api)
            for at_ms, phase, keycode in planned:
                if cancel_event is None:
                    remaining = started + at_ms / 1000.0 - time.monotonic()
                    if remaining > 0:
                        time.sleep(remaining)
                elif cancel_event.wait(max(0.0, started + at_ms / 1000.0 - time.monotonic())):
                    raise ActionCancelledError("设备动作已取消")
                if phase == "down":
                    if keycode in active:
                        raise ValueError(f"按键重复按下但尚未释放: {keycode}")
                    send(api, keycode, up=False)
                    active.add(keycode)
                    pressed.append(keycode)
                else:
                    if keycode not in active:
                        raise ValueError(f"按键释放前没有按下: {keycode}")
                    send(api, keycode, up=True)
                    active.discard(keycode)
            if restore_focus:
                time.sleep(0.06)
        finally:
            while pressed:
                keycode = pressed.pop()
                if keycode in active:
                    with contextlib.suppress(Exception):
                        send(api, keycode, up=True)
                    active.discard(keycode)
            if restore_focus:
                self._restore_previous_focus(api)

    def text(self, value: str, *, cancel_event: threading.Event | None = None) -> None:
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        window = self._refresh_target(api)
        # 文字写入先尝试安全的 UIA ValuePattern；它只作用于目标进程当前焦点且会回读校验，
        # 不切焦点。未命中再按连接模式回退，这样后台窗口也能可靠输入中文。
        if win32_uia.type_text(window.hwnd, window.pid, value, secure_guard=self.secure_guard):
            return
        background = self.post in ("sync", "message")
        if self.post == "hybrid":
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
        try:
            if not background:
                self._ensure_foreground(api)
            hwnd = self._key_window(api) if background else window.hwnd
            for unit in _utf16_units(value):
                if cancel_event is not None and cancel_event.is_set():
                    raise ActionCancelledError("设备动作已取消")
                if background:
                    self._deliver_message(api, hwnd, WM_CHAR, unit, 1)
                else:
                    if not self._is_foreground(api, hwnd):
                        raise RuntimeError("目标已失去前台焦点，已停止文字输入")
                    win32_input.send_unicode_global(api, unit)
                time.sleep(0.005)
            if self.post == "hybrid":
                time.sleep(0.06)
        finally:
            if self.post == "hybrid":
                self._restore_previous_focus(api)

    def close(self) -> None:
        self.held_keys.release(restore=False)
        self.agent_pointer.abandon()
        if self._wgc is not None:
            self._wgc.close()
            self._wgc = None
        self._target = None
        self._target_pid = 0
        self._target_start_time = None
        self._last_frame = None
        super().close()


__all__ = [
    "BLACK_FRAME_THRESHOLD",
    "MIN_WINDOW_SIZE",
    "PICKER_DEVICE_ID",
    "WINDOW_KEYS",
    "WinWindow",
    "WindowsWindowController",
    "available",
    "black_frame",
    "client_point",
    "discover",
    "filter_windows",
    "list_windows",
    "parse_handle",
    "pick_window",
    "wgc_available",
    "window_list_payload",
    "window_uri",
]
