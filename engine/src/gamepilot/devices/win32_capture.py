"""Windows 抓图后端：PrintWindow / BitBlt 屏幕与窗口 DC / WGC（官方 Windows Graphics Capture）。

从 `windows.py` 拆出（行为零变化）：三种后端的**回退顺序**由
`WindowsWindowController._capture` 决定，这里只提供「抓一帧」与「这一帧是不是全黑」。
WGC 使用 Windows 依赖 `windows-capture`；精简环境缺包时仍允许走其它抓图通道。

非 Windows 上 import 本模块是安全的（不构造 `WinDLL`，只做类型/常量引用）。
"""

from __future__ import annotations

import contextlib
import ctypes
import importlib.util
import logging
import sys
import threading
import time
from ctypes import wintypes
from typing import Any

import numpy as np

from .win32_api import (
    _BITMAPINFO,
    _BITMAPINFOHEADER,
    DIB_RGB_COLORS,
    SRCCOPY,
    WinWindow,
    _Api,
)

logger = logging.getLogger("gamepilot.devices.win32_capture")


# 整帧平均亮度低于它就算"黑屏"（用于抓图回退；真实游戏画面不会这么低）
BLACK_FRAME_THRESHOLD = 2.0


def black_frame(image: np.ndarray, threshold: float = BLACK_FRAME_THRESHOLD) -> bool:
    """整帧是否全黑（PrintWindow 抓 DX/独占窗口失败时的典型表现）。"""
    if image.size == 0:
        return True
    return float(image.mean()) < threshold


def _create_dib(
    api: _Api, width: int, height: int
) -> tuple[wintypes.HDC, wintypes.HBITMAP, ctypes.c_void_p, wintypes.HDC]:
    """建一块 32bpp、自上而下的 DIB（返回 memdc / hbitmap / bits / screen_dc）。"""
    screen_dc = api.user32.GetDC(None)
    mem_dc = api.gdi32.CreateCompatibleDC(screen_dc)
    bmi = _BITMAPINFO()
    bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    bmi.bmiHeader.biWidth = int(width)
    bmi.bmiHeader.biHeight = -int(height)  # 负数 = 自上而下，省一次翻转
    bmi.bmiHeader.biPlanes = 1
    bmi.bmiHeader.biBitCount = 32
    bmi.bmiHeader.biCompression = 0  # BI_RGB
    bits = ctypes.c_void_p()
    hbitmap = api.gdi32.CreateDIBSection(screen_dc, ctypes.byref(bmi), DIB_RGB_COLORS, ctypes.byref(bits), None, 0)
    return mem_dc, hbitmap, bits, screen_dc


def _read_dib(bits: ctypes.c_void_p, width: int, height: int) -> np.ndarray | None:
    if not bits.value or width <= 0 or height <= 0:
        return None
    buffer = ctypes.string_at(bits.value, width * height * 4)
    pixels = np.frombuffer(buffer, dtype=np.uint8)
    if pixels.size < width * height * 4:
        return None
    bgra = pixels[: width * height * 4].reshape(height, width, 4)
    # Windows DIB 是 BGRA（第 4 字节未用）；引擎内部统一 BGR
    return np.ascontiguousarray(bgra[:, :, :3])


def _with_dib(api: _Api, width: int, height: int, draw: Any) -> np.ndarray | None:
    """建 DIB → 交给 draw(memdc) 画 → 读回 ndarray → 清理。"""
    mem_dc = wintypes.HDC()
    hbitmap = wintypes.HBITMAP()
    bits = ctypes.c_void_p()
    screen_dc = wintypes.HDC()
    try:
        mem_dc, hbitmap, bits, screen_dc = _create_dib(api, width, height)
        if not mem_dc or not hbitmap or not bits.value:
            return None
        old = api.gdi32.SelectObject(mem_dc, hbitmap)
        try:
            if not draw(mem_dc):
                return None
            return _read_dib(bits, width, height)
        finally:
            if old:
                api.gdi32.SelectObject(mem_dc, old)
    finally:
        if hbitmap:
            api.gdi32.DeleteObject(hbitmap)
        if mem_dc:
            api.gdi32.DeleteDC(mem_dc)
        if screen_dc:
            api.user32.ReleaseDC(None, screen_dc)


def _capture_printwindow(api: _Api, hwnd: int, width: int, height: int, flags: int) -> np.ndarray | None:
    def draw(mem_dc: wintypes.HDC) -> bool:
        return bool(api.user32.PrintWindow(hwnd, mem_dc, flags))

    return _with_dib(api, width, height, draw)


def _capture_screen_region(api: _Api, left: int, top: int, width: int, height: int) -> np.ndarray | None:
    def draw(mem_dc: wintypes.HDC) -> bool:
        screen_dc = api.user32.GetDC(None)
        try:
            return bool(api.gdi32.BitBlt(mem_dc, 0, 0, width, height, screen_dc, left, top, SRCCOPY))
        finally:
            api.user32.ReleaseDC(None, screen_dc)

    return _with_dib(api, width, height, draw)


def _capture_window_dc(api: _Api, hwnd: int, width: int, height: int) -> np.ndarray | None:
    def draw(mem_dc: wintypes.HDC) -> bool:
        window_dc = api.user32.GetDC(hwnd)
        try:
            return bool(api.gdi32.BitBlt(mem_dc, 0, 0, width, height, window_dc, 0, 0, SRCCOPY))
        finally:
            api.user32.ReleaseDC(hwnd, window_dc)

    return _with_dib(api, width, height, draw)


def _crop_client(window: WinWindow, image: np.ndarray) -> np.ndarray | None:
    """整窗抓图 → 按客户区偏移裁剪（PrintWindow 不支持 CLIENTONLY 时的兜底）。"""
    offset_x = max(0, window.client_left - window.left)
    offset_y = max(0, window.client_top - window.top)
    width = min(window.client_width, image.shape[1] - offset_x)
    height = min(window.client_height, image.shape[0] - offset_y)
    if width <= 0 or height <= 0:
        return None
    return np.ascontiguousarray(image[offset_y : offset_y + height, offset_x : offset_x + width])


def wgc_available() -> bool:
    """本机能不能走 WGC 抓图（需要 `windows-capture` 包）。"""
    if sys.platform != "win32":
        return False
    try:
        return importlib.util.find_spec("windows_capture") is not None
    except Exception:
        return False


class _WgcGrabber:
    """后台 WGC 抓图线程：回调里裁好客户区，永远只保留最新一帧 BGR。

    WGC 是微软官方 API（Win10 1903+）：按窗口抓、支持 D3D/GPU 渲染、被别的窗口
    遮挡也能拿到内容，延迟和 CPU 占用都明显低于 `PrintWindow`。
    """

    def __init__(self, window: WinWindow) -> None:
        self.hwnd = window.hwnd
        self._window = window
        self._crop_window = window
        self._lock = threading.Lock()
        self._latest: np.ndarray | None = None
        self._latest_at = 0.0
        self._visibility_epoch = 0
        self._error: str | None = None
        self._control: Any = None
        self._capture: Any = None

    def update_window(self, window: WinWindow) -> None:
        with self._lock:
            if self._window.minimized != window.minimized:
                self._visibility_epoch += 1
                self._latest = None
            self._window = window
            # 最小化后 GetClientRect 可能变成 1×1；若 WGC 仍给出有效帧，按最后的正常客户区裁剪。
            if not window.minimized or self._crop_window.minimized:
                self._crop_window = window

    def _crop(self, frame: Any) -> np.ndarray | None:
        with self._lock:
            window = self._crop_window
        buffer = frame.frame_buffer
        height, width = buffer.shape[:2]
        offset_x = max(0, window.client_left - window.left)
        offset_y = max(0, window.client_top - window.top)
        crop_w = min(window.client_width, width - offset_x)
        crop_h = min(window.client_height, height - offset_y)
        if min(crop_w, crop_h) <= 1:
            return None
        # WGC 帧是 BGRA（整窗，含标题栏）；裁到客户区后取前 3 通道 → BGR
        return np.ascontiguousarray(buffer[offset_y : offset_y + crop_h, offset_x : offset_x + crop_w, :3])

    def _accept_frame(self, frame: Any) -> None:
        with self._lock:
            epoch = self._visibility_epoch
        try:
            image = self._crop(frame)
        except Exception as exc:
            with self._lock:
                if epoch == self._visibility_epoch:
                    self._error = f"WGC 帧处理失败: {exc}"
            return
        if image is not None:
            with self._lock:
                if epoch == self._visibility_epoch:
                    self._latest = image
                    self._latest_at = time.monotonic()
                    self._error = None

    def start(self) -> bool:
        try:
            from windows_capture import WindowsCapture
        except Exception as exc:
            logger.debug("windows-capture 不可用: %s", exc)
            return False
        try:
            capture = WindowsCapture(
                cursor_capture=False,
                draw_border=False,
                window_hwnd=self.hwnd,
                minimum_update_interval=40,  # ≈25fps，够状态机用，省 memcpy
            )
        except Exception as exc:
            with self._lock:
                self._error = f"WGC 初始化失败: {exc}"
            return False

        def on_frame_arrived(frame: Any, _control: Any) -> None:
            self._accept_frame(frame)

        def on_closed() -> None:
            with self._lock:
                self._visibility_epoch += 1
                self._latest = None
                self._error = "WGC 会话结束（目标窗口可能已关闭）"

        capture.event(on_frame_arrived)
        capture.event(on_closed)
        try:
            control = capture.start_free_threaded()
        except Exception as exc:
            with self._lock:
                self._error = f"WGC 启动失败: {exc}"
            return False
        with self._lock:
            self._capture = capture
            self._control = control
        return True

    def latest(self, timeout: float = 0.6) -> tuple[np.ndarray | None, str | None]:
        """取窗口帧；最小化时只接受该状态下仍在更新的帧。"""
        deadline = time.monotonic() + timeout
        while True:
            with self._lock:
                now = time.monotonic()
                fresh = not self._window.minimized or now - self._latest_at <= 0.5
                if self._latest is not None and fresh:
                    return self._latest, None
                if self._error is not None or now >= deadline:
                    return None, self._error
            time.sleep(min(0.01, deadline - now))

    def close(self) -> None:
        with self._lock:
            control = self._control
            self._control = None
            self._capture = None
            self._visibility_epoch += 1
            self._latest = None
        if control is not None:
            with contextlib.suppress(Exception):
                control.stop()
            with contextlib.suppress(Exception):
                control.wait()
