"""Windows 本机窗口自动化：把"一个 PC 窗口"当成一台设备。

链路（与 `macos.py` 同构，上层不用认识平台）：

- 枚举：`EnumWindows` + 进程名/标题/类名（`window.list` 的窗口选择器用）—— 见 `win32_api.py`
- 抓图：`PrintWindow(PW_RENDERFULLCONTENT | PW_CLIENTONLY)` 优先 —— 只抓这个窗口的
  **客户区**，被别的窗口挡住也能抓；返回全黑时按序回退 `PrintWindow` 整窗裁剪、
  `BitBlt` 屏幕 DC、`BitBlt` 窗口 DC（要求窗口可见、未被遮挡）—— 见 `win32_capture.py`
- 输入：两种通道（URI 参数 `post=`）
  - `post=global`（默认）：`SendInput` 系统级输入。点按前把目标窗口激活，坐标用
    `ClientToScreen` 换算成屏幕像素；手势结束把鼠标放回原处（`restoreCursor`）。
    这是**最可靠**的方式，但会抢鼠标/焦点。
  - `post=message`：`PostMessage` 直投窗口消息，**不抢鼠标、不抢焦点**，适合后台挂机；
    部分游戏用 DirectInput / 原始输入，会忽略窗口消息。
- 坐标：对外一律归一化 `[0,1]`（相对**客户区**），像素换算只在本平台内发生。
- URI：`Windows:///?hwnd=<十进制>`；也支持 `?pid=` / `?title=` / `?exe=` / `?class=` 兜底。

已知限制（写进 docs/rpc.md，不静默失败）：

- 独占全屏（exclusive fullscreen）窗口抓不到 —— 游戏改窗口化/无边框；
- 以管理员运行的游戏要求 GamePilot 也以管理员运行（UIPI 会拦下普通权限的输入）；
- 窗口最小化时屏幕 BitBlt 不可用，`PrintWindow` 也可能全黑，连接/截图会报错并提示还原窗口。

本模块保留 `WindowsWindowController`（连接/输入通道/前台后台策略/`touch/click/swipe/text/press/close`）
以及平台入口 `discover` / `window_list_payload`；Win32 底层、抓图后端、输入通道原语已拆到
`win32_api.py` / `win32_capture.py` / `win32_input.py`，原 `windows.py` 的公开名继续在本模块
re-export（历史 import 路径与测试 monkeypatch 点不变）。
"""

from __future__ import annotations

import ctypes
import logging
import sys
import time
from typing import Any

import numpy as np

from . import win32_input
from .base import (
    KIND_WINDOWS,
    STATUS_DISCOVERED,
    Controller,
    DeviceInfo,
    Size,
    register,
)
from .win32_api import (
    _INPUT,
    _KEYBDINPUT,
    _POINT,
    INPUT_KEYBOARD,
    KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE,
    MIN_WINDOW_SIZE,
    MK_LBUTTON,
    MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MOVE,
    PW_CLIENTONLY,
    PW_RENDERFULLCONTENT,
    WM_CHAR,
    WM_LBUTTONDOWN,
    WM_LBUTTONUP,
    WM_MOUSEMOVE,
    WinWindow,
    _Api,
    _api,
    _window_info,
    client_point,
    filter_windows,
    list_windows,
    parse_handle,
    pick_window,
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
    "ctrl": 0x11,
    "control": 0x11,
    "alt": 0x12,
    "menu": 0x5D,
    "printscreen": 0x2C,
    "pause": 0x13,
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
    """URI：``Windows:///?hwnd=<十进制>``，也支持 ``?pid=`` / ``?title=`` / ``?exe=`` / ``?class=``。"""

    scheme = "Windows"
    kind = "windows"
    description = "Windows 本机窗口（按窗口句柄抓图 + SendInput/PostMessage 控制）"

    def __init__(
        self,
        device_id: str = "",
        hwnd: str | int = "",
        pid: str | int = "",
        title: str = "",
        exe: str = "",
        class_name: str = "",
        post: str = "global",
        capture: str = "auto",
        activate: bool = True,
        restore_cursor: bool = True,
        cursor: bool = False,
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
        self.post = post_value if post_value in ("message", "sync", "hybrid") else "global"
        self.capture = (
            str(capture).lower() if str(capture).lower() in ("auto", "wgc", "printwindow", "screen") else "auto"
        )
        self.activate = bool(activate)
        self.restore_cursor = bool(restore_cursor)
        # 后台消息模式下的"光标跟随"：部分游戏/Slate UI 用系统光标位置（而不是消息里的
        # lParam）算点击落点。打开它会在手势期间临时把指针放到目标点、抬手后放回原处，
        # 但**不激活、不抢焦点** —— 是纯消息模式失败时的中间档。
        self.cursor_follow = bool(cursor)
        self.channel = "win32"
        self.link_note = ""
        self._target: WinWindow | None = None
        self._last_frame: np.ndarray | None = None
        self.capture_method = ""
        self._wgc: _WgcGrabber | None = None
        self._cursor_origin: tuple[int, int] | None = None
        self._gesture_active = False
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
        if window.client_width <= 0 or window.client_height <= 0:
            raise RuntimeError(
                f"窗口「{window.label}」的客户区是 0×0，抓不到画面"
                "（窗口可能刚启动/已最小化；先打开游戏窗口、还原后再挑一次）"
            )
        self._target = window
        self._last_frame = None
        self.capture_method = ""
        frame = self._capture(api)
        self._last_frame = frame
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
        self.link_note = (
            f"{window.process or '未知进程'} · {window.title or '（无标题）'}"
            f"（{frame.shape[1]}×{frame.shape[0]} 客户区）· 输入={mode} · 抓图={self.capture_method}{protected}"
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
        if self._target is not None:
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

    def _refresh_target(self, api: _Api) -> WinWindow:
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        info = _window_info(self._target.hwnd, api)
        if info is None:
            raise RuntimeError(f"目标窗口已关闭（#0x{self._target.hwnd:X}）；重新在设备弹层里绑定一个窗口再连接")
        self._target = info
        return info

    def _capture(self, api: _Api) -> np.ndarray:
        window = self._target
        if window is None:
            raise RuntimeError("窗口控制器未连接")
        width, height = window.client_size

        # 1) 官方 WGC 优先：GPU 窗口/被遮挡窗口都能抓，帧率也更高
        if self.capture in ("auto", "wgc"):
            if self._wgc is None and wgc_available():
                grabber = _WgcGrabber(window)
                if grabber.start():
                    self._wgc = grabber
                    logger.info("Windows 窗口抓图通道: WGC（%s）", window.label)
                elif self.capture == "wgc":
                    raise RuntimeError("WGC 启动失败：目标窗口可能已关闭，或缺少 windows-capture 组件")
            if self._wgc is not None:
                self._wgc.update_window(window)
                wgc_frame, error = self._wgc.latest(0.6 if self._last_frame is None else 0.05)
                if wgc_frame is not None and not black_frame(wgc_frame):
                    if self.capture_method != "wgc":
                        self.capture_method = "wgc"
                    return wgc_frame
                if error is not None:
                    logger.warning("WGC 抓图失败，回退 PrintWindow/BitBlt: %s", error)
                    self._wgc.close()
                    self._wgc = None
                if self.capture == "wgc":
                    raise RuntimeError(f"WGC 抓图失败：{error or '0.6s 内没有收到帧'}")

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
            hints.append("WGC 需要 Windows 10 1903+ 和可选依赖 windows-capture；也可以 capture=auto 自动回退")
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
            }
        )
        return data

    # ---------- 输入 ----------

    def _is_foreground(self, api: _Api, hwnd: int) -> bool:
        return win32_input.is_foreground(api, hwnd)

    def _ensure_foreground(self, api: _Api) -> None:
        if self._target is not None:
            win32_input.ensure_foreground(api, self._target, activate=self.activate)

    def _screen_abs(self, api: _Api, screen_x: int, screen_y: int) -> tuple[int, int]:
        return win32_input.screen_abs(api, screen_x, screen_y)

    def _send_global(self, api: _Api, flags: int, screen: tuple[int, int] | None = None) -> None:
        win32_input.send_global(api, flags, screen)

    def _send_key_global(self, api: _Api, vk: int, up: bool) -> None:
        win32_input.send_key_global(api, vk, up)

    def _deliver_message(self, api: _Api, hwnd: int, message: int, wparam: int, lparam: int) -> None:
        win32_input.deliver_message(api, hwnd, message, wparam, lparam, post=self.post)

    def _send_mouse_message(self, api: _Api, message: int, screen_x: int, screen_y: int, wparam: int = 0) -> None:
        """把鼠标消息投给屏幕点下**真正接收输入的子窗口**（坐标换算成该窗口客户区）。"""
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        win32_input.send_mouse_message(api, self._target.hwnd, message, screen_x, screen_y, wparam, post=self.post)

    def _post_key_message(self, api: _Api, vk: int, up: bool) -> None:
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        win32_input.post_key_message(api, self._target.hwnd, vk, up, post=self.post)

    def touch(self, phase: str, x: float, y: float) -> None:
        """实时触控：down/move/up。全局模式在 down 激活窗口、在 up 把指针放回原处。"""
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        window = self._refresh_target(api)
        if phase not in ("down", "move", "up"):
            raise ValueError(f"phase 必须是 down/move/up，收到: {phase}")
        # 防御：没有 down 的 move 一律丢弃。前端失焦丢过 pointerup 时会残留"正在拖"的状态，
        # 之后鼠标只是在画面上悬停就会不断发 move；hybrid/光标跟随模式会因此把系统指针
        # 拽到游戏窗口上（用户看到"鼠标一放到画面就被吸走"，录制也没法框选）。
        if phase == "move" and not self._gesture_active:
            return
        px, py = client_point(window, x, y)
        screen = (window.client_left + px, window.client_top + py)
        if self.post in ("message", "sync"):
            # 有些游戏/Slate UI 用系统光标位置算点击落点（而不是消息 lParam）；
            # cursor=1 时手势期间把指针放到目标点，抬手后放回 —— 不激活、不抢焦点。
            if phase == "down":
                self._gesture_active = True
            if self.cursor_follow:
                if phase == "down":
                    point = _POINT()
                    if api.user32.GetCursorPos(ctypes.byref(point)):
                        self._cursor_origin = (int(point.x), int(point.y))
                    api.user32.SetCursorPos(screen[0], screen[1])
                elif phase == "move":
                    api.user32.SetCursorPos(screen[0], screen[1])
            if phase == "down":
                self._send_mouse_message(api, WM_MOUSEMOVE, screen[0], screen[1])
                self._send_mouse_message(api, WM_LBUTTONDOWN, screen[0], screen[1], MK_LBUTTON)
            elif phase == "move":
                self._send_mouse_message(api, WM_MOUSEMOVE, screen[0], screen[1], MK_LBUTTON)
            else:
                self._send_mouse_message(api, WM_LBUTTONUP, screen[0], screen[1])
                self._gesture_active = False
                if self.cursor_follow:
                    self._restore_cursor(api)
            return

        if self.post == "hybrid":
            # 兼容模式：游戏只认真实输入 → 动作前把目标窗口切到前台，动作后把焦点还原给
            # 用户原来的窗口。会有很短的焦点闪烁，但单次点击/按键能真正生效。
            if phase == "down":
                self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
                self._ensure_foreground(api)
                self._gesture_active = True
                if self.restore_cursor:
                    point = _POINT()
                    if api.user32.GetCursorPos(ctypes.byref(point)):
                        self._cursor_origin = (int(point.x), int(point.y))
                self._send_global(api, MOUSEEVENTF_MOVE, screen)
                self._send_global(api, MOUSEEVENTF_LEFTDOWN)
            elif phase == "move":
                self._send_global(api, MOUSEEVENTF_MOVE, screen)
            else:
                self._send_global(api, MOUSEEVENTF_LEFTUP)
                time.sleep(0.06)
                self._gesture_active = False
                self._restore_cursor(api)
                self._restore_previous_focus(api)
            return

        if phase == "down":
            self._ensure_foreground(api)
            self._gesture_active = True
            if self.restore_cursor:
                point = _POINT()
                if api.user32.GetCursorPos(ctypes.byref(point)):
                    self._cursor_origin = (int(point.x), int(point.y))
            self._send_global(api, MOUSEEVENTF_MOVE, screen)
            self._send_global(api, MOUSEEVENTF_LEFTDOWN)
        elif phase == "move":
            self._send_global(api, MOUSEEVENTF_MOVE, screen)
        else:
            self._send_global(api, MOUSEEVENTF_LEFTUP)
            self._gesture_active = False
            self._restore_cursor(api)

    def _restore_previous_focus(self, api: _Api) -> None:
        """兼容模式收尾：把前台还给动作前的窗口（失败只记 debug，不打断自动化）。"""
        previous = self._previous_foreground
        self._previous_foreground = 0
        target_hwnd = self._target.hwnd if self._target is not None else 0
        win32_input.restore_previous_focus(api, previous, target_hwnd)

    def _restore_cursor(self, api: _Api) -> None:
        win32_input.restore_cursor(api, self._cursor_origin)
        self._cursor_origin = None

    def press(self, name: str) -> None:
        """按键：名字 → Windows 虚拟键码（和安卓/iOS/macOS 的按键名保持同一套）。"""
        key = name.strip().lower()
        vk = WINDOW_KEYS.get(key)
        if vk is None:
            raise ValueError(f"Windows 不支持的按键: {name}（支持: {', '.join(sorted(WINDOW_KEYS))}）")
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        if self.post in ("message", "sync"):
            self._post_key_message(api, vk, up=False)
            time.sleep(0.02)
            self._post_key_message(api, vk, up=True)
            return
        if self.post == "hybrid":
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
            try:
                self._ensure_foreground(api)
                self._send_key_global(api, vk, up=False)
                time.sleep(0.02)
                self._send_key_global(api, vk, up=True)
                time.sleep(0.06)
            finally:
                self._restore_previous_focus(api)
            return
        self._ensure_foreground(api)
        self._send_key_global(api, vk, up=False)
        time.sleep(0.02)
        self._send_key_global(api, vk, up=True)

    def text(self, value: str) -> None:
        api = _api()
        if api is None:
            raise RuntimeError("Windows 窗口自动化只在 Windows 上可用")
        units = _utf16_units(value)
        if self.post in ("message", "sync"):
            if self._target is None:
                raise RuntimeError("窗口控制器未连接")
            for unit in units:
                self._deliver_message(api, self._target.hwnd, WM_CHAR, unit, 1)
                time.sleep(0.005)
            return
        if self.post == "hybrid":
            self._previous_foreground = int(api.user32.GetForegroundWindow() or 0)
            try:
                self._ensure_foreground(api)
                for unit in units:
                    entry = _INPUT()
                    entry.type = INPUT_KEYBOARD
                    entry.union.ki = _KEYBDINPUT(
                        wVk=0,
                        wScan=unit,
                        dwFlags=KEYEVENTF_UNICODE,
                        time=0,
                        dwExtraInfo=0,
                    )
                    api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT))
                    entry.union.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
                    api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT))
                    time.sleep(0.005)
                time.sleep(0.06)
            finally:
                self._restore_previous_focus(api)
            return
        self._ensure_foreground(api)
        for unit in units:
            entry = _INPUT()
            entry.type = INPUT_KEYBOARD
            entry.union.ki = _KEYBDINPUT(
                wVk=0,
                wScan=unit,
                dwFlags=KEYEVENTF_UNICODE,
                time=0,
                dwExtraInfo=0,
            )
            api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT))
            entry.union.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP
            api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT))
            time.sleep(0.005)

    def close(self) -> None:
        if self._wgc is not None:
            self._wgc.close()
            self._wgc = None
        self._target = None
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

