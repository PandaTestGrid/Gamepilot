"""Windows Win32 底层封装：ctypes 常量/结构体、`_Api` 函数表、DPI 声明与窗口枚举。

从 `windows.py` 拆出（行为零变化）：
- 这里只有「Win32 API + 一个窗口是什么」（枚举/过滤/句柄解析/客户区坐标）；
- 抓图三种后端在 `win32_capture.py`，控制器与输入通道在 `windows.py`；
- `windows.py` 继续 re-export 本模块的公开名，历史 import 路径不变。

非 Windows 上 import 本模块是安全的：所有 `WinDLL` 构造都在 `_api()` 里惰性进行。
"""

from __future__ import annotations

import ctypes
import logging
import os
import sys
from ctypes import wintypes
from dataclasses import dataclass
from typing import Any

from .base import Size

logger = logging.getLogger("gamepilot.devices.win32_api")


# 太小的窗口（菜单、提示条、悬浮球）不作为设备
MIN_WINDOW_SIZE = (160, 120)


# ---------- Win32 常量 ----------

GWL_EXSTYLE = -20
WS_EX_TOOLWINDOW = 0x00000080
DWMWA_EXTENDED_FRAME_BOUNDS = 9
DWMWA_CLOAKED = 14

PW_CLIENTONLY = 0x00000001
PW_RENDERFULLCONTENT = 0x00000002
SRCCOPY = 0x00CC0020
DIB_RGB_COLORS = 0
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_LBUTTONUP = 0x0202
WM_RBUTTONDOWN = 0x0204
WM_RBUTTONUP = 0x0205
WM_MOUSEWHEEL = 0x020A
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_CHAR = 0x0102
MK_LBUTTON = 0x0001
MK_RBUTTON = 0x0002

# 子窗口命中测试：后台消息必须投递给真正处理输入的那个子窗口（Chromium/Electron 的
# 渲染窗、Tk 的 Canvas 都是子窗口，投给顶层会被丢掉）
CWP_SKIPINVISIBLE = 0x0001
CWP_SKIPDISABLED = 0x0002
CWP_SKIPTRANSPARENT = 0x0004

# 同步消息：SendMessageTimeout 直接把消息送到窗口过程，不经过对方消息队列。
# 很多游戏（UE / Unity）只处理"送进来"的消息，PostMessage 会被丢掉；
# SMTO_ABORTIFHUNG 防止目标卡死时把引擎拖住。
SMTO_ABORTIFHUNG = 0x0002
SEND_MESSAGE_TIMEOUT_MS = 200

SW_RESTORE = 9
SW_SHOW = 5
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_SHOWWINDOW = 0x0040
VK_MENU = 0x12
VK_LBUTTON = 0x01
GA_ROOT = 2
SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_ABSOLUTE = 0x8000
MOUSEEVENTF_VIRTUALDESK = 0x4000
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

# Windows 桌面壳/系统窗口：它们没有"可自动化内容"，列出来只会干扰选择
EXCLUDED_CLASSES = frozenset(
    {
        "progman",
        "workerw",
        "shell_traywnd",
        "shell_secondarytraywnd",
        "windows.ui.core.corewindow",
        "applicationmanager_deshellwindow",
        "foregroundstaging",
        "tasklist_thumbbar",
        "dv2controlhost",
    }
)


@dataclass
class WinWindow:
    """一个可以当设备用的顶层窗口（枚举结果，不代表已连接）。"""

    hwnd: int
    pid: int
    process: str
    title: str
    class_name: str
    left: int
    top: int
    width: int
    height: int
    client_left: int
    client_top: int
    client_width: int
    client_height: int
    minimized: bool = False
    protected: bool = False

    @property
    def label(self) -> str:
        if self.process and self.title:
            return f"{self.process} — {self.title}"
        return self.title or self.process or f"窗口 #{self.hwnd}"

    @property
    def client_size(self) -> Size:
        return (max(1, self.client_width), max(1, self.client_height))

    @property
    def uri(self) -> str:
        return window_uri(self.hwnd)

    def to_dict(self) -> dict[str, Any]:
        return {
            "handle": self.hwnd,
            "hwnd": self.hwnd,
            "pid": self.pid,
            "process": self.process,
            "app": self.process,  # 与 macOS 的 app 字段对齐：界面只有一套窗口列表
            "title": self.title,
            "class": self.class_name,
            "className": self.class_name,
            "label": self.label,
            "x": self.left,
            "y": self.top,
            "width": self.width,
            "height": self.height,
            "clientX": self.client_left,
            "clientY": self.client_top,
            "clientWidth": self.client_width,
            "clientHeight": self.client_height,
            "minimized": self.minimized,
            "protected": self.protected,
            "uri": self.uri,
            "deviceId": f"windows:{self.hwnd}",
        }


def parse_handle(value: int | str | None) -> int:
    """窗口句柄 → int。接受十进制、`0x1A2B` 十六进制；空白返回 0。"""
    if value is None or isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return max(0, value)
    text = str(value).strip()
    if not text:
        return 0
    try:
        handle = int(text, 0)
    except ValueError:
        # `0x` 前缀被 urlencode 成小写也认；再兜底按十进制
        try:
            handle = int(text, 16)
        except ValueError as exc:
            raise ValueError(f"窗口句柄不合法: {value!r}（十进制或 0x 十六进制）") from exc
    return max(0, handle)


def client_point(window: WinWindow, x: float, y: float) -> tuple[int, int]:
    """窗口内归一化坐标 → **客户区像素**坐标（钳到客户区范围内）。"""
    width, height = window.client_size
    px = round(max(0.0, min(1.0, x)) * (width - 1))
    py = round(max(0.0, min(1.0, y)) * (height - 1))
    return max(0, min(width - 1, px)), max(0, min(height - 1, py))


def window_uri(hwnd: int) -> str:
    return f"Windows:///?hwnd={int(hwnd)}"


def filter_windows(raw: list[dict[str, Any]]) -> list[WinWindow]:
    """从 EnumWindows 的原始记录里挑出"可以当设备用"的窗口（纯函数，可单测）。

    规则：可见、非工具窗口、非 DWM cloaked、有标题、尺寸够大、不是桌面壳；
    按 hwnd 去重（同一窗口不重复列）。
    """
    seen: set[int] = set()
    out: list[WinWindow] = []
    for item in raw:
        if not bool(item.get("visible", False)):
            continue
        if bool(item.get("tool_window", False)) or bool(item.get("cloaked", False)):
            continue
        hwnd = int(item.get("hwnd", 0) or 0)
        if hwnd <= 0 or hwnd in seen:
            continue
        title = str(item.get("title", "") or "").strip()
        class_name = str(item.get("class_name", "") or "").strip()
        if not title:
            continue
        if class_name.lower() in EXCLUDED_CLASSES:
            continue
        width = int(item.get("width", 0) or 0)
        height = int(item.get("height", 0) or 0)
        if not bool(item.get("minimized", False)) and (width < MIN_WINDOW_SIZE[0] or height < MIN_WINDOW_SIZE[1]):
            continue
        seen.add(hwnd)
        out.append(
            WinWindow(
                hwnd=hwnd,
                pid=int(item.get("pid", 0) or 0),
                process=str(item.get("process", "") or ""),
                title=title,
                class_name=class_name,
                left=int(item.get("left", 0) or 0),
                top=int(item.get("top", 0) or 0),
                width=width,
                height=height,
                client_left=int(item.get("client_left", item.get("left", 0)) or 0),
                client_top=int(item.get("client_top", item.get("top", 0)) or 0),
                client_width=max(1, int(item.get("client_width", width) or width)),
                client_height=max(1, int(item.get("client_height", height) or height)),
                minimized=bool(item.get("minimized", False)),
                protected=bool(item.get("protected", False)),
            )
        )
    return out


# ---------- Win32（ctypes）----------


class _RECT(ctypes.Structure):
    _fields_ = [
        ("left", wintypes.LONG),
        ("top", wintypes.LONG),
        ("right", wintypes.LONG),
        ("bottom", wintypes.LONG),
    ]


class _POINT(ctypes.Structure):
    _fields_ = [("x", wintypes.LONG), ("y", wintypes.LONG)]


class _FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", wintypes.DWORD), ("dwHighDateTime", wintypes.DWORD)]


class _GUITHREADINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("hwndActive", wintypes.HWND),
        ("hwndFocus", wintypes.HWND),
        ("hwndCapture", wintypes.HWND),
        ("hwndMenuOwner", wintypes.HWND),
        ("hwndMoveSize", wintypes.HWND),
        ("hwndCaret", wintypes.HWND),
        ("rcCaret", _RECT),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", _BITMAPINFOHEADER), ("bmiColors", wintypes.DWORD * 3)]


_LONG_PTR = ctypes.c_ssize_t
_ULONG_PTR = ctypes.c_size_t


class _MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", _ULONG_PTR),
    ]


class _HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", _MOUSEINPUT), ("ki", _KEYBDINPUT), ("hi", _HARDWAREINPUT)]


class _INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", _INPUTUNION)]


# `WINFUNCTYPE` 只在 Windows 上存在：非 Windows 用 CFUNCTYPE 占位，保证 import 安全
# （非 Windows 上永远不会真的去 EnumWindows）。
_WNDENUMPROC: Any = (
    ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    if hasattr(ctypes, "WINFUNCTYPE")
    else ctypes.CFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
)


class _Api:
    """Win32 函数入口 + 一次性的 DPI 声明（只在 Windows 上构造）。"""

    def __init__(self) -> None:
        self.user32: Any = ctypes.WinDLL("user32", use_last_error=True)
        self.gdi32: Any = ctypes.WinDLL("gdi32", use_last_error=True)
        self.dwmapi: Any = ctypes.WinDLL("dwmapi", use_last_error=True)
        self.kernel32: Any = ctypes.WinDLL("kernel32", use_last_error=True)
        self._configure()
        self._dpi_ready = False

    def _configure(self) -> None:
        user32, gdi32, dwmapi, kernel32 = self.user32, self.gdi32, self.dwmapi, self.kernel32
        user32.EnumWindows.argtypes = [_WNDENUMPROC, wintypes.LPARAM]
        user32.EnumWindows.restype = wintypes.BOOL
        user32.IsWindow.argtypes = [wintypes.HWND]
        user32.IsWindow.restype = wintypes.BOOL
        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.IsWindowVisible.restype = wintypes.BOOL
        user32.IsIconic.argtypes = [wintypes.HWND]
        user32.IsIconic.restype = wintypes.BOOL
        user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
        user32.GetWindowTextLengthW.restype = ctypes.c_int
        user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetWindowTextW.restype = ctypes.c_int
        user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.GetClassNameW.restype = ctypes.c_int
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetWindowThreadProcessId.restype = wintypes.DWORD
        user32.GetGUIThreadInfo.argtypes = [wintypes.DWORD, ctypes.POINTER(_GUITHREADINFO)]
        user32.GetGUIThreadInfo.restype = wintypes.BOOL
        user32.GetWindowLongPtrW.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.GetWindowLongPtrW.restype = _LONG_PTR
        user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(_RECT)]
        user32.GetWindowRect.restype = wintypes.BOOL
        user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(_RECT)]
        user32.GetClientRect.restype = wintypes.BOOL
        user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(_POINT)]
        user32.ClientToScreen.restype = wintypes.BOOL
        user32.GetCursorPos.argtypes = [ctypes.POINTER(_POINT)]
        user32.GetCursorPos.restype = wintypes.BOOL
        user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
        user32.GetAsyncKeyState.restype = ctypes.c_short
        user32.WindowFromPoint.argtypes = [_POINT]
        user32.WindowFromPoint.restype = wintypes.HWND
        user32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
        user32.GetAncestor.restype = wintypes.HWND
        user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        user32.SetCursorPos.restype = wintypes.BOOL
        user32.GetForegroundWindow.restype = wintypes.HWND
        user32.SetForegroundWindow.argtypes = [wintypes.HWND]
        user32.SetForegroundWindow.restype = wintypes.BOOL
        user32.BringWindowToTop.argtypes = [wintypes.HWND]
        user32.BringWindowToTop.restype = wintypes.BOOL
        user32.SwitchToThisWindow.argtypes = [wintypes.HWND, wintypes.BOOL]
        user32.SwitchToThisWindow.restype = None
        user32.SetWindowPos.argtypes = [
            wintypes.HWND,
            wintypes.HWND,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.UINT,
        ]
        user32.SetWindowPos.restype = wintypes.BOOL
        user32.SetFocus.argtypes = [wintypes.HWND]
        user32.SetFocus.restype = wintypes.HWND
        user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        user32.ShowWindow.restype = wintypes.BOOL
        user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
        user32.AttachThreadInput.restype = wintypes.BOOL
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.PostMessageW.restype = wintypes.BOOL
        user32.SendMessageTimeoutW.argtypes = [
            wintypes.HWND,
            wintypes.UINT,
            wintypes.WPARAM,
            wintypes.LPARAM,
            wintypes.UINT,
            wintypes.UINT,
            ctypes.POINTER(ctypes.c_size_t),
        ]
        user32.SendMessageTimeoutW.restype = ctypes.c_size_t
        user32.RealChildWindowFromPoint.argtypes = [wintypes.HWND, _POINT]
        user32.RealChildWindowFromPoint.restype = wintypes.HWND
        user32.ChildWindowFromPointEx.argtypes = [wintypes.HWND, _POINT, wintypes.UINT]
        user32.ChildWindowFromPointEx.restype = wintypes.HWND
        user32.ScreenToClient.argtypes = [wintypes.HWND, ctypes.POINTER(_POINT)]
        user32.ScreenToClient.restype = wintypes.BOOL
        user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
        user32.SendInput.restype = wintypes.UINT
        user32.MapVirtualKeyW.argtypes = [wintypes.UINT, wintypes.UINT]
        user32.MapVirtualKeyW.restype = wintypes.UINT
        user32.GetSystemMetrics.argtypes = [ctypes.c_int]
        user32.GetSystemMetrics.restype = ctypes.c_int
        user32.PrintWindow.argtypes = [wintypes.HWND, wintypes.HDC, wintypes.UINT]
        user32.PrintWindow.restype = wintypes.BOOL
        user32.GetDC.argtypes = [wintypes.HWND]
        user32.GetDC.restype = wintypes.HDC
        user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
        user32.ReleaseDC.restype = ctypes.c_int

        gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
        gdi32.CreateCompatibleDC.restype = wintypes.HDC
        gdi32.CreateDIBSection.argtypes = [
            wintypes.HDC,
            ctypes.POINTER(_BITMAPINFO),
            wintypes.UINT,
            ctypes.POINTER(ctypes.c_void_p),
            wintypes.HANDLE,
            wintypes.DWORD,
        ]
        gdi32.CreateDIBSection.restype = wintypes.HBITMAP
        gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
        gdi32.SelectObject.restype = wintypes.HGDIOBJ
        gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
        gdi32.DeleteObject.restype = wintypes.BOOL
        gdi32.DeleteDC.argtypes = [wintypes.HDC]
        gdi32.DeleteDC.restype = wintypes.BOOL
        gdi32.BitBlt.argtypes = [
            wintypes.HDC,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.HDC,
            ctypes.c_int,
            ctypes.c_int,
            wintypes.DWORD,
        ]
        gdi32.BitBlt.restype = wintypes.BOOL

        dwmapi.DwmGetWindowAttribute.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        dwmapi.DwmGetWindowAttribute.restype = ctypes.c_long

        kernel32.GetCurrentThreadId.restype = wintypes.DWORD
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL
        kernel32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE,
            wintypes.DWORD,
            wintypes.LPWSTR,
            ctypes.POINTER(wintypes.DWORD),
        ]
        kernel32.QueryFullProcessImageNameW.restype = wintypes.BOOL
        kernel32.GetProcessTimes.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
            ctypes.POINTER(_FILETIME),
        ]
        kernel32.GetProcessTimes.restype = wintypes.BOOL

    def enable_dpi_awareness(self) -> None:
        """声明进程 DPI 感知：否则缩放 125%/150% 时窗口矩形与像素坐标会被系统虚拟化。"""
        if self._dpi_ready:
            return
        self._dpi_ready = True
        try:
            setter = getattr(self.user32, "SetProcessDpiAwarenessContext", None)
            if setter is not None and setter(ctypes.c_void_p(-4)):
                return
        except Exception as exc:  # pragma: no cover - 老系统没有这个 API
            logger.debug("SetProcessDpiAwarenessContext 不可用: %s", exc)
        try:
            ctypes.WinDLL("shcore").SetProcessDpiAwareness(2)
            return
        except Exception as exc:  # pragma: no cover
            logger.debug("SetProcessDpiAwareness 不可用: %s", exc)
        try:
            self.user32.SetProcessDPIAware()
        except Exception as exc:  # pragma: no cover
            logger.debug("SetProcessDPIAware 不可用: %s", exc)


_API: _Api | None = None


def _api() -> _Api | None:
    """惰性构造 Win32 入口；非 Windows 返回 None（import 时不碰 windll）。"""
    global _API
    if sys.platform != "win32":
        return None
    if _API is None:
        _API = _Api()
    _API.enable_dpi_awareness()
    return _API


# ---------- 窗口查询 ----------


def _window_text(api: _Api, hwnd: int) -> str:
    length = int(api.user32.GetWindowTextLengthW(hwnd))
    if length <= 0:
        return ""
    buffer = ctypes.create_unicode_buffer(length + 1)
    api.user32.GetWindowTextW(hwnd, buffer, length + 1)
    return buffer.value


def _class_name(api: _Api, hwnd: int) -> str:
    buffer = ctypes.create_unicode_buffer(256)
    api.user32.GetClassNameW(hwnd, buffer, 256)
    return buffer.value


def _window_rect(api: _Api, hwnd: int) -> tuple[int, int, int, int]:
    """窗口外框（优先 DWM 扩展边框，退回 GetWindowRect）。"""
    rect = _RECT()
    result = api.dwmapi.DwmGetWindowAttribute(
        hwnd,
        DWMWA_EXTENDED_FRAME_BOUNDS,
        ctypes.byref(rect),
        ctypes.sizeof(_RECT),
    )
    if (result != 0 or rect.right <= rect.left or rect.bottom <= rect.top) and not api.user32.GetWindowRect(
        hwnd, ctypes.byref(rect)
    ):
        return (0, 0, 0, 0)
    return (
        int(rect.left),
        int(rect.top),
        max(0, int(rect.right - rect.left)),
        max(0, int(rect.bottom - rect.top)),
    )


def _client_rect(api: _Api, hwnd: int) -> tuple[int, int, int, int]:
    """客户区的 (屏幕 x, 屏幕 y, 宽, 高)。"""
    rect = _RECT()
    if not api.user32.GetClientRect(hwnd, ctypes.byref(rect)):
        return (0, 0, 0, 0)
    origin = _POINT(0, 0)
    if not api.user32.ClientToScreen(hwnd, ctypes.byref(origin)):
        return (0, 0, 0, 0)
    return (
        int(origin.x),
        int(origin.y),
        max(0, int(rect.right - rect.left)),
        max(0, int(rect.bottom - rect.top)),
    )


def _deepest_child(api: _Api, hwnd: int, screen_x: int, screen_y: int) -> tuple[int, int, int]:
    """找到屏幕点下**真正接收鼠标输入的子窗口**，返回 (hwnd, 该窗口客户区 x, y)。

    后台消息模式的坑：Chromium/Electron 的输入在 `Chrome_RenderWidgetHostHWND` 子窗口，
    Tk 的输入在 Canvas 子窗口 —— 把 `WM_LBUTTONDOWN` 投给顶层窗口会被直接丢掉
    （用户看到的就是"后台模式点了没反应"）。这里沿子窗口树一路下钻到最深的那个。
    """
    current = hwnd
    for _ in range(8):
        point = _POINT(screen_x, screen_y)
        if not api.user32.ScreenToClient(current, ctypes.byref(point)):
            break
        child = int(api.user32.RealChildWindowFromPoint(current, point) or 0)
        if child == 0 or child == current:
            child = int(
                api.user32.ChildWindowFromPointEx(
                    current,
                    point,
                    CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT,
                )
                or 0
            )
        if child == 0 or child == current:
            return current, int(point.x), int(point.y)
        current = child
    point = _POINT(screen_x, screen_y)
    api.user32.ScreenToClient(current, ctypes.byref(point))
    return current, int(point.x), int(point.y)


def _is_cloaked(api: _Api, hwnd: int) -> bool:
    """DWM cloak：窗口"存在但不可见"（虚拟桌面切走 / UWP 后台）。"""
    value = ctypes.c_int(0)
    result = api.dwmapi.DwmGetWindowAttribute(
        hwnd,
        DWMWA_CLOAKED,
        ctypes.byref(value),
        ctypes.sizeof(value),
    )
    return result == 0 and value.value != 0


def _process_name(api: _Api, pid: int) -> tuple[str, bool]:
    """进程可执行文件名 + 是否受保护（拿不到句柄通常意味着对方以管理员/更高权限运行）。"""
    if pid <= 0:
        return ("", False)
    handle = api.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return ("", True)
    try:
        buffer = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        if not api.kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return ("", True)
        return (os.path.basename(buffer.value), False)
    finally:
        api.kernel32.CloseHandle(handle)


def _window_info(hwnd: int, api: _Api | None = None) -> WinWindow | None:
    """按句柄取一个窗口的完整信息（不过滤：最小化/无标题的句柄也能解析）。"""
    api = api or _api()
    if api is None or hwnd <= 0:
        return None
    if not api.user32.IsWindow(hwnd):
        return None
    pid_value = wintypes.DWORD(0)
    api.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_value))
    pid = int(pid_value.value)
    process, protected = _process_name(api, pid)
    left, top, width, height = _window_rect(api, hwnd)
    client_left, client_top, client_width, client_height = _client_rect(api, hwnd)
    return WinWindow(
        hwnd=int(hwnd),
        pid=pid,
        process=process,
        title=_window_text(api, hwnd),
        class_name=_class_name(api, hwnd),
        left=left,
        top=top,
        width=width,
        height=height,
        client_left=client_left,
        client_top=client_top,
        client_width=client_width,
        client_height=client_height,
        minimized=bool(api.user32.IsIconic(hwnd)),
        protected=protected,
    )


def process_start_time(api: _Api, pid: int) -> int | None:
    """进程创建时间（FILETIME 64 位）。拿不到（受保护/权限更高）返回 None。"""
    if pid <= 0:
        return None
    handle = api.kernel32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
    if not handle:
        return None
    try:
        created = _FILETIME()
        exited = _FILETIME()
        kernel = _FILETIME()
        user = _FILETIME()
        if not api.kernel32.GetProcessTimes(
            handle,
            ctypes.byref(created),
            ctypes.byref(exited),
            ctypes.byref(kernel),
            ctypes.byref(user),
        ):
            return None
        return (int(created.dwHighDateTime) << 32) | int(created.dwLowDateTime)
    finally:
        api.kernel32.CloseHandle(handle)


def _window_pid(api: _Api, hwnd: int) -> int:
    pid_value = wintypes.DWORD(0)
    api.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_value))
    return int(pid_value.value)


def _same_process(api: _Api, hwnd: int, pid: int, start_time: int | None) -> bool:
    if hwnd <= 0 or pid <= 0 or not api.user32.IsWindow(hwnd):
        return False
    if _window_pid(api, hwnd) != pid:
        return False
    if start_time is not None:
        current = process_start_time(api, pid)
        if current is None or current != start_time:
            return False
    return True


def focus_window(
    api: _Api,
    root_hwnd: int,
    *,
    pid: int,
    start_time: int | None = None,
) -> int:
    """目标窗口所在 UI 线程当前真正接收键盘输入的窗口。

    依次取线程的焦点窗口 / 光标所在窗口 / 活动窗口，且必须仍属于同一个进程实例；
    都拿不到就退回顶层窗口（保持以前的行为，不让后台输入直接失效）。
    """
    if root_hwnd <= 0 or not api.user32.IsWindow(root_hwnd):
        return 0
    thread_id = int(api.user32.GetWindowThreadProcessId(root_hwnd, None))
    if thread_id:
        info = _GUITHREADINFO()
        info.cbSize = ctypes.sizeof(_GUITHREADINFO)
        if api.user32.GetGUIThreadInfo(thread_id, ctypes.byref(info)):
            for candidate in (info.hwndFocus, info.hwndCaret, info.hwndActive):
                hwnd = int(candidate or 0)
                if _same_process(api, hwnd, pid, start_time):
                    return hwnd
    return root_hwnd


def _raw_window(api: _Api, hwnd: int) -> dict[str, Any]:
    info = _window_info(hwnd, api)
    if info is None:
        return {}
    closed = bool(info.width <= 0 or info.height <= 0)
    return {
        "hwnd": info.hwnd,
        "pid": info.pid,
        "process": info.process,
        "title": info.title,
        "class_name": info.class_name,
        "left": info.left,
        "top": info.top,
        "width": info.width,
        "height": info.height,
        "client_left": info.client_left,
        "client_top": info.client_top,
        "client_width": info.client_width,
        "client_height": info.client_height,
        "minimized": info.minimized,
        "protected": info.protected,
        "visible": bool(api.user32.IsWindowVisible(hwnd)) and not closed,
        "tool_window": bool(api.user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & WS_EX_TOOLWINDOW),
        "cloaked": _is_cloaked(api, hwnd),
    }


def _exclude_process(process: str) -> bool:
    """GamePilot 自己的窗口不列（它也会出现在 EnumWindows 里）。"""
    name = os.path.basename(process).lower()
    return name.startswith("gamepilot")


def _enumerate_raw(api: _Api, include_own: bool) -> list[dict[str, Any]]:
    own_pid = os.getpid()
    raw: list[dict[str, Any]] = []

    def _callback(hwnd: int, _lparam: int) -> bool:
        try:
            pid_value = wintypes.DWORD(0)
            api.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid_value))
            pid = int(pid_value.value)
            if not include_own and pid == own_pid:
                return True
            item = _raw_window(api, hwnd)
            if not item:
                return True
            if not include_own and _exclude_process(str(item.get("process", ""))):
                return True
            raw.append(item)
        except Exception as exc:  # 单个坏窗口不能拖垮整次枚举
            logger.debug("枚举窗口失败 hwnd=%s: %s", hwnd, exc)
        return True

    callback = _WNDENUMPROC(_callback)
    api.user32.EnumWindows(callback, 0)
    return raw


def list_windows(include_own: bool = False) -> list[WinWindow]:
    """当前可以当设备用的窗口（按 EnumWindows 的 z 序返回，最前面的在前）。"""
    api = _api()
    if api is None:
        return []
    return filter_windows(_enumerate_raw(api, include_own=include_own))


class _WNDCLASSW(ctypes.Structure):
    _fields_ = [
        ("style", ctypes.c_uint),
        ("lpfnWndProc", ctypes.c_void_p),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", ctypes.c_void_p),
        ("hIcon", ctypes.c_void_p),
        ("hCursor", ctypes.c_void_p),
        ("hbrBackground", ctypes.c_void_p),
        ("lpszMenuName", ctypes.c_wchar_p),
        ("lpszClassName", ctypes.c_wchar_p),
    ]


class _MSG(ctypes.Structure):
    _fields_ = [
        ("hwnd", ctypes.c_void_p),
        ("message", ctypes.c_uint),
        ("wParam", ctypes.c_size_t),
        ("lParam", ctypes.c_ssize_t),
        ("time", ctypes.c_uint),
        ("pt", _POINT),
        ("lPrivate", ctypes.c_uint),
    ]


class _PickOverlay:
    """屏幕选窗口时的高亮框：点击穿透、不抢焦点、置顶的描边窗口。

    用 layered window 的 color-key 做透明底，WM_PAINT 只画一圈边框；
    `WS_EX_TRANSPARENT` 让鼠标点击落到目标窗口而不是这层框上。
    """

    _CLASS = "GamePilotPickOverlay"
    _COLOR_KEY = 0x00030201  # RGB(1,2,3)：透明色键，边框不用这个颜色
    _BORDER = 0x00FF8D4C  # RGB(76,141,255)
    _WM_PAINT = 0x000F
    _WM_ERASEBKGND = 0x0014
    _WS_POPUP = 0x80000000
    _WS_EX_LAYERED = 0x00080000
    _WS_EX_TRANSPARENT = 0x00000020
    _WS_EX_TOOLWINDOW = 0x00000080
    _WS_EX_TOPMOST = 0x00000008
    _WS_EX_NOACTIVATE = 0x08000000
    _LWA_COLORKEY = 0x1
    _NULL_BRUSH = 5

    def __init__(self, api: _Api) -> None:
        self._u = api.user32
        self._g = getattr(api, "gdi32", None)
        self.hwnd = 0
        if self._g is None or not hasattr(self._u, "CreateWindowExW"):
            return
        user32, gdi32 = self._u, self._g
        kernel32 = getattr(api, "kernel32", None)
        if kernel32 is None:
            return
        user32.RegisterClassW.argtypes = [ctypes.POINTER(_WNDCLASSW)]
        user32.RegisterClassW.restype = ctypes.c_ushort
        user32.CreateWindowExW.argtypes = [
            ctypes.c_uint,
            ctypes.c_wchar_p,
            ctypes.c_wchar_p,
            ctypes.c_uint,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
        ]
        user32.CreateWindowExW.restype = ctypes.c_void_p
        user32.DefWindowProcW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_size_t,
            ctypes.c_ssize_t,
        ]
        user32.DefWindowProcW.restype = ctypes.c_ssize_t
        user32.SetLayeredWindowAttributes.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_ubyte,
            ctypes.c_uint,
        ]
        user32.GetDC.argtypes = [ctypes.c_void_p]
        user32.GetDC.restype = ctypes.c_void_p
        user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        user32.GetClientRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(_RECT)]
        user32.GetClientRect.restype = wintypes.BOOL
        user32.InvalidateRect.argtypes = [ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL]
        user32.ValidateRect.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        user32.ValidateRect.restype = wintypes.BOOL
        user32.SetWindowPos.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        user32.SetWindowPos.restype = wintypes.BOOL
        user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
        user32.ShowWindow.restype = wintypes.BOOL
        user32.UpdateWindow.argtypes = [ctypes.c_void_p]
        user32.UpdateWindow.restype = wintypes.BOOL
        user32.PeekMessageW.argtypes = [
            ctypes.POINTER(_MSG),
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_uint,
            ctypes.c_uint,
        ]
        user32.PeekMessageW.restype = wintypes.BOOL
        user32.TranslateMessage.argtypes = [ctypes.POINTER(_MSG)]
        user32.TranslateMessage.restype = wintypes.BOOL
        user32.DispatchMessageW.argtypes = [ctypes.POINTER(_MSG)]
        user32.DispatchMessageW.restype = ctypes.c_ssize_t
        user32.DestroyWindow.argtypes = [ctypes.c_void_p]
        user32.DestroyWindow.restype = wintypes.BOOL
        gdi32.CreatePen.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        gdi32.CreatePen.restype = ctypes.c_void_p
        gdi32.CreateSolidBrush.argtypes = [ctypes.c_uint]
        gdi32.CreateSolidBrush.restype = ctypes.c_void_p
        user32.FillRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(_RECT), ctypes.c_void_p]
        user32.FillRect.restype = ctypes.c_int
        gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        gdi32.SelectObject.restype = ctypes.c_void_p
        gdi32.GetStockObject.argtypes = [ctypes.c_int]
        gdi32.GetStockObject.restype = ctypes.c_void_p
        gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
        gdi32.DeleteObject.restype = wintypes.BOOL
        gdi32.Rectangle.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
        ]
        gdi32.Rectangle.restype = wintypes.BOOL

        self._proc = ctypes.WINFUNCTYPE(
            ctypes.c_ssize_t,
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_size_t,
            ctypes.c_ssize_t,
        )(self._on_message)
        kernel32.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
        kernel32.GetModuleHandleW.restype = ctypes.c_void_p
        instance = kernel32.GetModuleHandleW(None)
        wc = _WNDCLASSW()
        wc.lpfnWndProc = ctypes.cast(self._proc, ctypes.c_void_p)
        wc.hInstance = instance
        wc.lpszClassName = self._CLASS
        user32.RegisterClassW(ctypes.byref(wc))  # 已注册过就忽略返回值
        exstyle = (
            self._WS_EX_LAYERED
            | self._WS_EX_TRANSPARENT
            | self._WS_EX_TOOLWINDOW
            | self._WS_EX_TOPMOST
            | self._WS_EX_NOACTIVATE
        )
        handle = user32.CreateWindowExW(
            exstyle, self._CLASS, "", self._WS_POPUP, 0, 0, 0, 0, None, None, instance, None
        )
        if not handle:
            return
        user32.SetLayeredWindowAttributes(handle, self._COLOR_KEY, 255, self._LWA_COLORKEY)
        user32.ShowWindow(handle, 0)
        self.hwnd = int(handle)

    def _on_message(self, hwnd: int, msg: int, _wparam: int, _lparam: int) -> int:
        if msg == self._WM_ERASEBKGND:
            return 1
        if msg == self._WM_PAINT:
            user32, gdi32 = self._u, self._g
            hdc = user32.GetDC(hwnd)
            if hdc:
                rect = _RECT()
                user32.GetClientRect(hwnd, ctypes.byref(rect))
                # 先整块填成 color-key（透视掉），再画边框
                key_brush = gdi32.CreateSolidBrush(self._COLOR_KEY)
                user32.FillRect(hdc, ctypes.byref(rect), key_brush)
                gdi32.DeleteObject(key_brush)
                pen = gdi32.CreatePen(0, 2, self._BORDER)
                old_pen = gdi32.SelectObject(hdc, pen)
                old_brush = gdi32.SelectObject(hdc, gdi32.GetStockObject(self._NULL_BRUSH))
                gdi32.Rectangle(hdc, 1, 1, rect.right - 1, rect.bottom - 1)
                gdi32.SelectObject(hdc, old_brush)
                gdi32.SelectObject(hdc, old_pen)
                gdi32.DeleteObject(pen)
                user32.ReleaseDC(hwnd, hdc)
            user32.ValidateRect(hwnd, None)
            return 0
        return int(self._u.DefWindowProcW(hwnd, msg, _wparam, _lparam))

    def pump(self) -> None:
        """处理这个线程的窗口消息（WM_PAINT 不是 UpdateWindow 发的话要走消息队列）。"""
        if not self.hwnd:
            return
        msg = _MSG()
        while self._u.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):  # PM_REMOVE
            self._u.TranslateMessage(ctypes.byref(msg))
            self._u.DispatchMessageW(ctypes.byref(msg))

    def move(self, left: int, top: int, width: int, height: int) -> None:
        if not self.hwnd:
            return
        # SWP_NOACTIVATE | SWP_SHOWWINDOW；EX_TOPMOST 保证盖在目标窗口上
        self._u.SetWindowPos(self.hwnd, None, left - 2, top - 2, width + 4, height + 4, 0x0010 | 0x0040)
        self._u.InvalidateRect(self.hwnd, None, True)
        # 引擎没有消息循环：同步触发一次 WM_PAINT，否则框只是一块没画过的透明层
        self._u.UpdateWindow(self.hwnd)

    def hide(self) -> None:
        if self.hwnd:
            self._u.ShowWindow(self.hwnd, 0)

    def close(self) -> None:
        if self.hwnd:
            self._u.DestroyWindow(self.hwnd)
            self.hwnd = 0


def pick_window(timeout: float = 15.0, api: _Api | None = None) -> dict[str, Any] | None:
    """等用户在屏幕上点一个窗口，返回它（`window.pick`）。

    用 `GetAsyncKeyState` 轮询全局左键（不装钩子、不需要管理员），命中后
    `WindowFromPoint` → 顶层窗口 → 和 `window.list` 同一份窗口信息。
    等待期间在鼠标下的窗口上画一圈高亮框（点击穿透），点 GamePilot 自己的窗口会忽略继续等。
    """
    import time

    api = api or _api()
    if api is None:
        return None
    point = _POINT()
    deadline = time.time() + max(1.0, timeout)
    previous_down = False
    overlay = _PickOverlay(api)
    try:
        while time.time() < deadline:
            down = bool(int(api.user32.GetAsyncKeyState(VK_LBUTTON)) & 0x8000)
            info = None
            if api.user32.GetCursorPos(ctypes.byref(point)):
                hwnd = int(api.user32.WindowFromPoint(point) or 0)
                root = int(api.user32.GetAncestor(hwnd, GA_ROOT) or hwnd)
                candidate = _window_info(root, api)
                if (
                    candidate is not None
                    and not _exclude_process(candidate.process)
                    and candidate.width >= 40
                ):
                    info = candidate
            if info is None:
                overlay.hide()
            else:
                overlay.move(info.left, info.top, info.width, info.height)
            if down and not previous_down and info is not None:
                return info.to_dict()
            previous_down = down
            overlay.pump()
            time.sleep(0.03)
        return None
    finally:
        overlay.close()
