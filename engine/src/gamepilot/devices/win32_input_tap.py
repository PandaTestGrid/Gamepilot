"""Windows 键盘急停和按住说话；仅前台 AI 控制时转发真实鼠标接管意图。

钩子线程由 Win32 消息唤醒，回调只入队并放行；业务逻辑在消费线程执行。
"""

from __future__ import annotations

import ctypes
import logging
import queue
import sys
import threading
import time
from collections.abc import Callable
from ctypes import wintypes

from ..core.user_input import INPUT_EVENT_TAG, UserInputEvent
from .win32_agent_pointer import active_pointer

logger = logging.getLogger("gamepilot.devices.win32_input_tap")

WH_KEYBOARD_LL = 13
WH_MOUSE_LL = 14
PM_NOREMOVE = 0x0000

WM_QUIT = 0x0012
WM_KEYDOWN = 0x0100
WM_KEYUP = 0x0101
WM_SYSKEYDOWN = 0x0104
WM_SYSKEYUP = 0x0105
VK_ESCAPE = 0x1B

_KEY_NAMES = {
    0x11: "ctrl",
    0xA2: "ctrl",
    0xA3: "ctrl",
    0x10: "shift",
    0xA0: "shift",
    0xA1: "shift",
    0x12: "alt",
    0xA4: "alt",
    0xA5: "alt",
    0x5B: "win",
    0x5C: "win",
    0x20: "space",
}


class _KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


def keyboard_event(message: int, vk: int, extra: int, t: float) -> UserInputEvent | None:
    key = _KEY_NAMES.get(int(vk), "")
    if message in (WM_KEYDOWN, WM_SYSKEYDOWN):
        return UserInputEvent(kind="key_down", tag=int(extra), t=t, escape=int(vk) == VK_ESCAPE, key=key)
    if message in (WM_KEYUP, WM_SYSKEYUP):
        return UserInputEvent(kind="key_up", tag=int(extra), t=t, key=key)
    return None


class _MSLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("pt", wintypes.POINT),
        ("mouseData", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


def mouse_event(message: int, info: _MSLLHOOKSTRUCT, token: str) -> UserInputEvent | None:
    if info.flags & 1 or info.dwExtraInfo == INPUT_EVENT_TAG:
        return None
    if message == 0x0200:
        kind = "mouse_move"
    elif message in (0x0201, 0x0204, 0x0207, 0x020B):
        kind = "mouse_down"
    elif message in (0x020A, 0x020E):
        kind = "scroll"
    else:
        return None
    return UserInputEvent(kind, t=time.monotonic(), pointer_session=token)


class WindowsInputMonitor:
    def __init__(self, on_event: Callable[[UserInputEvent], None], *, mouse_takeover: bool = False) -> None:
        self._mouse_takeover = mouse_takeover
        self._on_event = on_event
        self._queue: queue.SimpleQueue[UserInputEvent | None] = queue.SimpleQueue()
        self._stopping = threading.Event()
        self._ready = threading.Event()
        self._lock = threading.Lock()
        self._ok = False
        self._started = False
        self._post_quit: Callable[[], bool] | None = None

    def start(self) -> bool:
        if sys.platform != "win32":
            return False
        with self._lock:
            if self._stopping.is_set():
                return False
            if not self._started:
                self._started = True
                threading.Thread(target=self._consume, name="input-tap-consumer", daemon=True).start()
                threading.Thread(target=self._run, name="input-tap", daemon=True).start()
        if not self._ready.wait(1.5):
            self.stop()
            return False
        return self._ok and not self._stopping.is_set()

    def stop(self) -> None:
        with self._lock:
            if self._stopping.is_set():
                return
            self._stopping.set()
            self._queue.put(None)
            if self._post_quit is not None and not self._post_quit():
                logger.warning("唤醒键盘监听线程失败（错误码 %s）", ctypes.get_last_error())

    def _consume(self) -> None:
        while True:
            item = self._queue.get()
            if item is None or self._stopping.is_set():
                return
            try:
                self._on_event(item)
            except Exception:
                logger.exception("处理系统输入事件失败")

    def _run(self) -> None:
        try:
            user32 = ctypes.WinDLL("user32", use_last_error=True)
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            proc_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
            user32.SetWindowsHookExW.argtypes = [
                ctypes.c_int,
                proc_type,
                ctypes.c_void_p,
                wintypes.DWORD,
            ]
            user32.SetWindowsHookExW.restype = ctypes.c_void_p
            user32.CallNextHookEx.argtypes = [
                ctypes.c_void_p,
                ctypes.c_int,
                wintypes.WPARAM,
                wintypes.LPARAM,
            ]
            user32.CallNextHookEx.restype = ctypes.c_ssize_t
            user32.UnhookWindowsHookEx.argtypes = [ctypes.c_void_p]
            user32.UnhookWindowsHookEx.restype = wintypes.BOOL
            user32.PeekMessageW.argtypes = [
                ctypes.POINTER(wintypes.MSG),
                ctypes.c_void_p,
                wintypes.UINT,
                wintypes.UINT,
                wintypes.UINT,
            ]
            user32.PeekMessageW.restype = wintypes.BOOL
            user32.GetMessageW.argtypes = [
                ctypes.POINTER(wintypes.MSG),
                wintypes.HWND,
                wintypes.UINT,
                wintypes.UINT,
            ]
            user32.GetMessageW.restype = ctypes.c_int  # -1 表示失败，0 表示 WM_QUIT。
            user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
            user32.PostThreadMessageW.restype = wintypes.BOOL
            user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
            user32.TranslateMessage.restype = wintypes.BOOL
            user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
            user32.DispatchMessageW.restype = ctypes.c_ssize_t
            kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
            kernel32.GetModuleHandleW.restype = ctypes.c_void_p
            kernel32.GetCurrentThreadId.argtypes = []
            kernel32.GetCurrentThreadId.restype = wintypes.DWORD

            message = wintypes.MSG()
            message_ptr = ctypes.byref(message)
            # 只调用一次以创建线程消息队列，确保 stop 能投递 WM_QUIT。
            user32.PeekMessageW(message_ptr, None, 0, 0, PM_NOREMOVE)
            thread_id = kernel32.GetCurrentThreadId()
            with self._lock:
                if self._stopping.is_set():
                    return
                self._post_quit = lambda: bool(user32.PostThreadMessageW(thread_id, WM_QUIT, 0, 0))

            def keyboard_proc(n_code: int, w_param: int, l_param: int) -> int:
                try:
                    if n_code >= 0 and not self._stopping.is_set():
                        info = ctypes.cast(l_param, ctypes.POINTER(_KBDLLHOOKSTRUCT)).contents
                        if info.dwExtraInfo != INPUT_EVENT_TAG:
                            event = keyboard_event(
                                int(w_param), int(info.vkCode), int(info.dwExtraInfo), time.monotonic()
                            )
                            if event is not None:
                                self._queue.put(event)
                except Exception:
                    logger.exception("键盘钩子回调失败")
                return int(user32.CallNextHookEx(None, n_code, w_param, l_param))

            def mouse_proc(n_code: int, w_param: int, l_param: int) -> int:
                token = active_pointer()
                if token and n_code >= 0 and not self._stopping.is_set():
                    info = ctypes.cast(l_param, ctypes.POINTER(_MSLLHOOKSTRUCT)).contents
                    event = mouse_event(int(w_param), info, token)
                    if event:
                        self._queue.put(event)
                return int(user32.CallNextHookEx(None, n_code, w_param, l_param))

            callback = proc_type(keyboard_proc)
            module = kernel32.GetModuleHandleW(None)
            hook = user32.SetWindowsHookExW(WH_KEYBOARD_LL, callback, module, 0)
            if not hook:
                logger.warning(
                    "全局键盘监听安装失败（错误码 %s）；Esc×2 急停不可用",
                    ctypes.get_last_error(),
                )
                return

            mouse_hook = None
            try:
                if self._mouse_takeover:
                    mouse_callback = proc_type(mouse_proc)
                    mouse_hook = user32.SetWindowsHookExW(WH_MOUSE_LL, mouse_callback, module, 0)
                    if not mouse_hook:
                        logger.warning("AI 鼠标接管不可用（错误码 %s）", ctypes.get_last_error())
                self._ok = True
                self._ready.set()
                while not self._stopping.is_set():
                    result = user32.GetMessageW(message_ptr, None, 0, 0)
                    if result < 0:
                        raise ctypes.WinError(ctypes.get_last_error())
                    if result == 0:
                        break
                    user32.TranslateMessage(message_ptr)
                    user32.DispatchMessageW(message_ptr)
            finally:
                if mouse_hook:
                    user32.UnhookWindowsHookEx(mouse_hook)
                if not user32.UnhookWindowsHookEx(hook):
                    logger.debug("卸载键盘钩子失败（错误码 %s）", ctypes.get_last_error())
        except Exception:
            logger.exception("全局键盘监听线程失败")
        finally:
            with self._lock:
                self._post_quit = None
                self._ok = False
            self.stop()
            self._ready.set()
