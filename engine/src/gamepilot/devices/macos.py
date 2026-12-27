"""macOS 本机窗口自动化。

把"一个应用窗口"当成一台设备：枚举窗口 → 选一个（或直接给句柄）→ 只抓这个窗口的画面 →
点/拖/打字都换算到它的坐标系里。

- 枚举：`CGWindowListCopyWindowInfo`（`kCGWindowNumber` 就是窗口句柄）
- 抓图：`CGWindowListCreateImage(..., kCGWindowListOptionIncludingWindow, handle, ...)`
  —— 只抓目标窗口，不受其它窗口遮挡影响
- 控制：`CGEvent` 鼠标/键盘。坐标用**窗口原点的全局点坐标**（屏幕坐标，非像素），
  所以 Retina 缩放不影响映射。
  点按优先走**辅助功能 API**（`AXPress`）：完全后台执行，不动鼠标、不抢焦点 ——
  适合"录好工作流后台回放"；目标没有可操作元素时（游戏、自绘界面）自动退回鼠标事件。

  两种鼠标投递方式（`Mac:///?window=…&post=pid|global`）：

  | 模式 | 鼠标/焦点 | 可靠性 |
  |---|---|---|
  | `pid`（默认） | **完全不动**（CGEventPostToPid 直投目标进程） | 部分 App 会忽略直投（如 Finder） |
  | `global` | 会激活目标 App、指针被挪到点击处（点完自动放回原处） | 和真人操作一样可靠 |

  所以：想一边用它一边干活 → 保持 `pid`；发现点了没反应 → 换 `global`。

权限（macOS 必需，缺了会抓不到画面）：

    系统设置 → 隐私与安全性 → **屏幕录制**：给运行 GamePilot 的程序（终端 / 应用本体）打勾
    系统设置 → 隐私与安全性 → **辅助功能**：控制别人的窗口需要它

`CGPreflightScreenCaptureAccess()` 可以预先判断有没有屏幕录制权限。

Windows 侧同一套接口，换成 `EnumWindows` / `PrintWindow`+`BitBlt` / `SendInput` 即可，
上层（设备列表、坐标映射、工作流）不用改。
"""

from __future__ import annotations

import logging
import sys
import time
from dataclasses import dataclass
from typing import Any

import numpy as np

from ..core.bezier_trajectory import play_tap
from ..core.user_input import INPUT_EVENT_TAG
from .base import (
    KIND_WINDOWS,
    STATUS_DISCOVERED,
    Controller,
    DeviceInfo,
    Size,
    register,
)

logger = logging.getLogger("gamepilot.devices.macos")

KIND_MACOS = "macos"

# 太小的窗口（菜单、提示条）不作为设备
MIN_WINDOW_SIZE = (160, 120)


# 归一化坐标 → 窗口内点坐标
def window_point(
    bounds: tuple[float, float, float, float],
    x: float,
    y: float,
) -> tuple[float, float]:
    """窗口内归一化坐标 → 全局屏幕点坐标（CGEvent 用的就是屏幕点）。"""
    left, top, width, height = bounds
    return (left + max(0.0, min(1.0, x)) * width, top + max(0.0, min(1.0, y)) * height)


def _ax() -> Any:
    try:
        import ApplicationServices

        return ApplicationServices
    except Exception as exc:
        logger.debug("辅助功能 API 不可用: %s", exc)
        return None


def _quartz() -> Any:
    try:
        import Quartz

        return Quartz
    except Exception as exc:  # 非 macOS 或缺 pyobjc
        logger.debug("Quartz 不可用: %s", exc)
        return None


def _process_started_at(pid: int) -> float | None:
    """进程启动时刻（Unix 秒）。拿不到返回 None；用来识别 pid 被系统复用。"""
    if pid <= 0:
        return None
    try:
        from AppKit import NSRunningApplication

        app = NSRunningApplication.runningApplicationWithProcessIdentifier_(pid)
        launched = app.launchDate() if app is not None else None
        return float(launched.timeIntervalSince1970()) if launched is not None else None
    except Exception as exc:
        logger.debug("读取进程启动时间失败: %s", exc)
        return None


def _find_window(handle: int) -> MacWindow | None:
    """按句柄取窗口（不要求它在当前屏幕可见：最小化/切桌面的窗口也要能核对身份）。"""
    quartz = _quartz()
    if quartz is None or handle <= 0:
        return None
    raw = quartz.CGWindowListCopyWindowInfo(quartz.kCGWindowListOptionAll, quartz.kCGNullWindowID) or []
    for item in raw:
        if int(item.get("kCGWindowNumber", 0) or 0) != handle:
            continue
        bounds = item.get("kCGWindowBounds", {}) or {}
        return MacWindow(
            handle=handle,
            pid=int(item.get("kCGWindowOwnerPID", 0) or 0),
            app=str(item.get("kCGWindowOwnerName", "") or ""),
            title=str(item.get("kCGWindowName", "") or ""),
            left=float(bounds.get("X", 0)),
            top=float(bounds.get("Y", 0)),
            width=float(bounds.get("Width", 0)),
            height=float(bounds.get("Height", 0)),
            layer=int(item.get("kCGWindowLayer", 0) or 0),
        )
    return None


_SECURE_SUBROLES = frozenset({"AXSecureTextField"})
_TEXT_ROLES = frozenset({"AXTextField", "AXTextArea", "AXSearchField"})


def is_secure_field(role: str, subrole: str) -> bool:
    return subrole in _SECURE_SUBROLES or role in _SECURE_SUBROLES


def is_text_field(role: str, subrole: str) -> bool:
    return role in _TEXT_ROLES and not is_secure_field(role, subrole)


def normalize_ax_text(value: str) -> str:
    return value.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")


def _occurrence_count(needle: str, haystack: str) -> int:
    count = 0
    start = 0
    while True:
        index = haystack.find(needle, start)
        if index < 0:
            return count
        count += 1
        start = index + len(needle)


def did_ax_insert(
    text: str,
    before: str,
    after: str,
    *,
    require_count_increase: bool,
) -> bool:
    """回读校验：AX 写入后值里确实多了这段文字（容忍换行/NBSP 归一化）。"""
    needle = normalize_ax_text(text)
    if not needle:
        return False
    old = normalize_ax_text(before)
    new = normalize_ax_text(after)
    if new == old or needle not in new:
        return False
    if require_count_increase and needle in old:
        return _occurrence_count(needle, new) > _occurrence_count(needle, old)
    return True


def available() -> bool:
    """本平台能不能做窗口自动化（macOS + pyobjc）。"""
    return _quartz() is not None


def screen_capture_allowed() -> bool:
    quartz = _quartz()
    if quartz is None:
        return False
    try:
        return bool(quartz.CGPreflightScreenCaptureAccess())
    except Exception:
        return False


@dataclass
class MacWindow:
    handle: int
    pid: int
    app: str
    title: str
    left: float
    top: float
    width: float
    height: float
    layer: int = 0

    @property
    def bounds(self) -> tuple[float, float, float, float]:
        return (self.left, self.top, self.width, self.height)

    @property
    def label(self) -> str:
        return f"{self.app} — {self.title}" if self.title else self.app

    def to_dict(self) -> dict[str, Any]:
        return {
            "handle": self.handle,
            "pid": self.pid,
            "app": self.app,
            "title": self.title,
            "label": self.label,
            "x": round(self.left),
            "y": round(self.top),
            "width": round(self.width),
            "height": round(self.height),
            "uri": f"Mac:///?window={self.handle}",
            "deviceId": f"{KIND_MACOS}:{self.handle}",
        }


def filter_windows(raw: list[dict[str, Any]]) -> list[MacWindow]:
    """从 CGWindowListCopyWindowInfo 的原始字典里挑出"可以当设备用"的窗口。

    规则：普通层（layer 0）、够大、有归属 App；按 App+标题去重（同一窗口的多个层只留一个）。
    抽成纯函数是为了能单测 —— 窗口列表依赖真实桌面，没法在测试里造。
    """
    out: list[MacWindow] = []
    seen: set[tuple[str, str]] = set()
    for item in raw:
        layer = int(item.get("kCGWindowLayer", 0))
        if layer != 0:
            continue
        bounds = item.get("kCGWindowBounds", {}) or {}
        width = float(bounds.get("Width", 0))
        height = float(bounds.get("Height", 0))
        if width < MIN_WINDOW_SIZE[0] or height < MIN_WINDOW_SIZE[1]:
            continue
        app = str(item.get("kCGWindowOwnerName", "") or "")
        title = str(item.get("kCGWindowName", "") or "")
        handle = int(item.get("kCGWindowNumber", 0))
        if not app or not handle:
            continue
        key = (app, title)
        if key in seen:
            continue
        seen.add(key)
        out.append(
            MacWindow(
                handle=handle,
                pid=int(item.get("kCGWindowOwnerPID", 0)),
                app=app,
                title=title,
                left=float(bounds.get("X", 0)),
                top=float(bounds.get("Y", 0)),
                width=width,
                height=height,
                layer=layer,
            )
        )
    return out


def list_windows(include_own: bool = True) -> list[MacWindow]:
    """当前屏幕上可以抓的窗口（需要屏幕录制权限才能拿到标题）。"""
    quartz = _quartz()
    if quartz is None:
        return []
    options = quartz.kCGWindowListOptionOnScreenOnly | quartz.kCGWindowListExcludeDesktopElements
    raw = quartz.CGWindowListCopyWindowInfo(options, quartz.kCGNullWindowID) or []
    windows = filter_windows(list(raw))
    if not include_own:
        windows = [item for item in windows if item.app.lower() != "gamepilot"]
    return windows


def discover() -> list[DeviceInfo]:
    """设备列表里给一个"本机窗口"入口；具体窗口由界面上的选择器给（见 mac.windows）。"""
    if not available():
        return []
    count = len(list_windows(include_own=False))
    note = f"{count} 个可选窗口" if screen_capture_allowed() else "缺屏幕录制权限，抓到的是空白"
    return [
        DeviceInfo(
            id=f"{KIND_MACOS}:picker",
            uri="Mac:///?window=0",
            name=f"本机窗口（macOS）· {note}",
            kind=KIND_WINDOWS,
            status=STATUS_DISCOVERED,
            serial="macos",
            model="macOS 窗口自动化",
            error=None,
        )
    ]


def window_list_payload(include_own: bool = False) -> dict[str, Any]:
    """`window.list` 的 macOS 分支（界面直接拿 `uri`/`deviceId` 连接）。"""
    if not available():
        return {
            "platform": "darwin" if sys.platform == "darwin" else sys.platform,
            "allowed": False,
            "note": "macOS 窗口自动化只在 macOS 上可用",
            "windows": [],
        }
    allowed = screen_capture_allowed()
    windows = list_windows(include_own=include_own)
    note = f"{len(windows)} 个可选窗口" if allowed else "缺少「屏幕录制」权限：能连上，但抓到的画面是空白"
    return {
        "platform": "darwin",
        "allowed": allowed,
        "note": note,
        "windows": [item.to_dict() for item in windows],
    }


@register
class MacWindowController(Controller):
    """URI: ``Mac:///?window=<句柄>``，也支持 ``?pid=<pid>`` / ``?app=<App 名>``。"""

    scheme = "Mac"
    kind = "windows"
    supports_mouse_buttons = True
    supports_scroll = True
    description = "macOS 本机窗口（按窗口句柄抓图 + CGEvent 控制）"

    def __init__(
        self,
        device_id: str = "",
        window: str | int = "",
        pid: str | int = "",
        app: str = "",
        activate: bool = False,
        post: str = "pid",
        strategy: str = "auto",
        restore_cursor: bool = True,
        secure_guard: bool = True,
        **options: Any,
    ) -> None:
        super().__init__(device_id or f"{KIND_MACOS}:{window or pid or app}", **options)
        self.window_ref = str(window or "")
        self.pid_ref = int(pid) if pid else 0
        self.app_ref = app
        # 控制方式：
        #   post="pid"（默认）→ CGEventPostToPid 直接投给目标进程：
        #       **不移动你的鼠标、不抢焦点**，你可以一边用它一边干活
        #   post="global"     → 走系统事件流（更像真人操作，但会接管鼠标/焦点）
        # strategy="auto"：点按优先走辅助功能（AXPress，完全后台、不动鼠标、不抢焦点），
        # 目标没有可操作元素（游戏/自绘界面）时才退回鼠标事件
        self.strategy = strategy
        self.ax_clicks = 0
        self.post_to_pid = post != "global"
        self.activate = activate if post == "global" else False
        # 全局模式会真的把鼠标拽到点击位置 → 点完放回原处（默认开）
        self.restore_cursor = restore_cursor
        # 识别到密码/安全输入框时拒绝输入；游戏等拿不到 AX 焦点的目标不受影响
        self.secure_guard = bool(secure_guard)
        self.channel = "quartz"
        self.link_note = ""
        self._target: MacWindow | None = None
        # 绑定时的进程身份：窗口句柄被复用 / 进程重启后拒绝继续投事件。
        self._target_pid = 0
        self._target_started_at: float | None = None
        self._cursor_origin: tuple[float, float] | None = None
        self._last_frame: np.ndarray | None = None
        self._frame_seq = 0

    # ---------- 连接 ----------

    def connect(self) -> None:
        quartz = _quartz()
        if quartz is None:
            raise RuntimeError("这个功能只在 macOS 上可用（需要 pyobjc 的 Quartz）")
        window = self._resolve_window()
        if window is None:
            raise RuntimeError(
                "没找到目标窗口。`Mac:///?window=<句柄>` / `?pid=<pid>` / `?app=<App 名>` 三选一，"
                "句柄可以在界面上的窗口列表里看到"
            )
        if not screen_capture_allowed():
            raise RuntimeError(
                "没有屏幕录制权限，抓窗口会得到空白。"
                "去「系统设置 → 隐私与安全性 → 屏幕录制」勾上运行 GamePilot 的程序（终端或应用本体）后重启它"
            )
        self._target = window
        self._target_pid = window.pid
        self._target_started_at = _process_started_at(window.pid)
        self.channel = "quartz"
        self.link_note = (
            f"{window.label}（{round(window.width)}x{round(window.height)} @{round(window.left)},{round(window.top)}）"
        )
        # 试抓一帧：确认句柄还有效、权限真的够
        frame = self._capture()
        self._last_frame = frame
        self._connected = True

    def target_screen_rect(self) -> tuple[float, float, float, float] | None:
        """Window bounds in screen points (the captured frame's coordinate space)."""
        target = self._target
        if target is None:
            return None
        return (float(target.left), float(target.top), float(target.width), float(target.height))

    def _resolve_window(self) -> MacWindow | None:
        # 先 exclude 本进程窗口，匹配失败再 include_own 重试。
        windows = list_windows(include_own=False) or list_windows()
        resolved = self._match_window(windows)
        if resolved is None and self.window_ref:
            resolved = self._match_window(list_windows(include_own=True))
        return resolved

    def _match_window(self, windows: list[MacWindow]) -> MacWindow | None:
        if self.window_ref:
            handle = int(self.window_ref)
            for item in windows:
                if item.handle == handle:
                    return item
            # 句柄可能刚被系统重排：拿不到就回退到"还在的同一个 App"
            return None
        if self.pid_ref:
            for item in windows:
                if item.pid == self.pid_ref:
                    return item
            return None
        if self.app_ref:
            for item in windows:
                if self.app_ref.lower() in item.app.lower():
                    return item
        return windows[0] if windows else None

    @property
    def display_name(self) -> str:
        return self._target.label if self._target is not None else ""

    # ---------- 采集 ----------

    @property
    def resolution(self) -> Size:
        if self._last_frame is not None:
            return (int(self._last_frame.shape[1]), int(self._last_frame.shape[0]))
        if self._target is not None:
            return (round(self._target.width), round(self._target.height))
        return (0, 0)

    @property
    def link_fps(self) -> float:
        return 0.0

    def _capture(self) -> np.ndarray:
        quartz = _quartz()
        if quartz is None or self._target is None:
            raise RuntimeError("窗口控制器未就绪")
        image = quartz.CGWindowListCreateImage(
            quartz.CGRectNull,
            quartz.kCGWindowListOptionIncludingWindow,
            self._target.handle,
            quartz.kCGWindowImageBoundsIgnoreFraming,
        )
        if image is None:
            raise RuntimeError("抓窗口失败（窗口可能已关闭，或没有屏幕录制权限）")
        width = int(quartz.CGImageGetWidth(image))
        height = int(quartz.CGImageGetHeight(image))
        stride = int(quartz.CGImageGetBytesPerRow(image))
        provider = quartz.CGImageGetDataProvider(image)
        data = bytes(quartz.CGDataProviderCopyData(provider))
        buffer = np.frombuffer(data, dtype=np.uint8)
        # 每行可能有对齐填充：先按 stride 切，再取前 width*4 字节
        usable = height * stride
        rows = buffer[:usable].reshape(height, stride)
        pixels = rows[:, : width * 4].reshape(height, width, 4)
        return np.ascontiguousarray(pixels[:, :, :3])

    def screenshot(self) -> np.ndarray:
        if self._target is None:
            raise RuntimeError("窗口控制器未连接")
        self._refresh_geometry()
        frame = self._capture()
        self._last_frame = frame
        self._frame_seq += 1
        return frame

    def to_dict(self) -> dict[str, Any]:
        data = super().to_dict()
        data.update(
            {
                "channel": self.channel,
                "linkNote": self.link_note,
                "window": self._target.to_dict() if self._target else None,
                "post": "pid" if self.post_to_pid else "global",
                "strategy": self.strategy,
                "axClicks": self.ax_clicks,
                "activate": self.activate,
                "restoreCursor": self.restore_cursor,
                "secureGuard": self.secure_guard,
            }
        )
        return data

    # ---------- 控制 ----------

    def _post(self, event: Any, restore: bool = False) -> None:
        """投递事件。

        - `post="pid"`（默认）：`CGEventPostToPid` 直投目标进程，**鼠标与焦点都不动**
          （用户反馈过"控制本机窗口会和我抢鼠标"）；代价是部分 App 会忽略直投事件
        - `post="global"`：走系统事件流，和真人操作一样可靠，但会激活目标 App、
          指针被挪到点击处 —— 所以**手势结束**时把指针放回原处（拖动中途不回位，否则会打断拖动）
        """
        quartz = _quartz()
        assert quartz is not None
        try:
            # 打上自己的标记：全局输入监听据此忽略自动注入的事件（否则连按 Esc 会把自己急停）。
            quartz.CGEventSetIntegerValueField(
                event,
                getattr(quartz, "kCGEventSourceUserData", 42),
                INPUT_EVENT_TAG,
            )
        except Exception as exc:
            logger.debug("给 CGEvent 打标记失败（继续投递）: %s", exc)
        if self.post_to_pid and self._target is not None:
            quartz.CGEventPostToPid(self._target.pid, event)
            return
        if self.activate and self._target is not None:
            self._activate_app(quartz)
        quartz.CGEventPost(quartz.kCGHIDEventTap, event)
        if restore and self.restore_cursor:
            self._restore_cursor(quartz)

    def _restore_cursor(self, quartz: Any) -> None:
        if self._cursor_origin is None:
            return
        warp = quartz.CGEventCreateMouseEvent(
            None, quartz.kCGEventMouseMoved, self._cursor_origin, quartz.kCGMouseButtonLeft
        )
        quartz.CGEventPost(quartz.kCGHIDEventTap, warp)
        self._cursor_origin = None

    def _activate_app(self, quartz: Any) -> None:
        """把目标 App 激活：多数 App 只理会发给前台窗口的点击。"""
        if self._target is None:
            return
        try:
            from AppKit import NSApplicationActivateIgnoringOtherApps, NSRunningApplication

            app = NSRunningApplication.runningApplicationWithProcessIdentifier_(self._target.pid)
            if app is not None:
                app.activateWithOptions_(NSApplicationActivateIgnoringOtherApps)
                time.sleep(0.06)
        except Exception as exc:
            logger.debug("激活 App 失败（继续直接投事件）: %s", exc)

    def _mouse(
        self,
        kind: str,
        x: float,
        y: float,
        restore: bool = False,
        *,
        button: str = "left",
    ) -> None:
        quartz = _quartz()
        if quartz is None or self._target is None:
            raise RuntimeError("窗口控制器未连接")
        px, py = window_point(self._target.bounds, x, y)
        cg_button = quartz.kCGMouseButtonRight if button == "right" else quartz.kCGMouseButtonLeft
        event = quartz.CGEventCreateMouseEvent(None, kind, (px, py), cg_button)
        self._post(event, restore=restore)

    def _refresh_geometry(self) -> None:
        """窗口可能被用户挪动/改尺寸/关闭 —— 手势开始时刷一次，整段手势都用同一套坐标。

        同时复核目标进程身份：句柄被系统复用或目标进程重启后必须拒绝，不能把输入发给新进程。
        """
        if self._target is None:
            return
        item = _find_window(self._target.handle)
        if item is None:
            raise RuntimeError(
                f"目标窗口已关闭或不可用（#{self._target.handle}）；重新在设备弹层里绑定窗口再连接"
            )
        if self._target_pid and item.pid != self._target_pid:
            raise RuntimeError(
                f"目标窗口句柄 #{item.handle} 已被其他进程复用"
                f"（pid {self._target_pid} → {item.pid}）；重新在设备弹层里绑定窗口再连接"
            )
        if self._target_started_at is not None:
            current = _process_started_at(item.pid)
            if current is None or abs(current - self._target_started_at) > 0.5:
                raise RuntimeError(
                    f"目标进程已重启或退出（pid {item.pid}）；重新在设备弹层里绑定窗口再连接"
                )
        self._target = item

    def touch(self, phase: str, x: float, y: float) -> None:
        quartz = _quartz()
        assert quartz is not None
        if phase == "down":
            self._refresh_geometry()  # 只在这一段手势开始时刷新，拖到一半移动窗口也不会算错
            if not self.post_to_pid and self.restore_cursor:
                quartz_now = _quartz()
                if quartz_now is not None:
                    point = quartz_now.CGEventGetLocation(quartz_now.CGEventCreate(None))
                    self._cursor_origin = (point.x, point.y)
        mapping = {
            "down": quartz.kCGEventLeftMouseDown,
            "move": quartz.kCGEventLeftMouseDragged,
            "up": quartz.kCGEventLeftMouseUp,
        }
        if phase not in mapping:
            raise ValueError(f"phase 必须是 down/move/up，收到: {phase}")
        self._mouse(mapping[phase], x, y, restore=phase == "up")

    def click(
        self,
        x: float,
        y: float,
        duration: float = 0.05,
        path: list[tuple[float, float]] | None = None,
        *,
        button: str = "left",
    ) -> None:
        """点一下：有拟人轨迹时走触控；否则优先辅助功能，不行再鼠标事件。"""
        self._refresh_geometry()
        if button not in ("left", "right"):
            raise ValueError(f"macOS 仅支持 left/right 点击，收到: {button}")
        if button == "right":
            quartz = _quartz()
            if quartz is None or self._target is None:
                raise RuntimeError("窗口控制器未连接")
            self._mouse(quartz.kCGEventRightMouseDown, x, y, button="right")
            time.sleep(max(0.01, min(duration, 0.2)))
            self._mouse(quartz.kCGEventRightMouseUp, x, y, button="right", restore=True)
            return
        if path:
            play_tap(self.touch, (x, y), duration, path)
            return
        if self.strategy in ("auto", "ax") and self._ax_press(x, y):
            self.ax_clicks += 1
            return
        play_tap(self.touch, (x, y), duration)

    def scroll(self, x: float, y: float, delta_x: float = 0, delta_y: float = 0) -> None:
        """Mouse wheel at a normalized window point; positive delta_y scrolls up."""
        self._refresh_geometry()
        quartz = _quartz()
        if quartz is None or self._target is None:
            raise RuntimeError("窗口控制器未连接")
        dx = round(delta_x)
        dy = round(delta_y)
        if dx == 0 and dy == 0:
            return
        px, py = window_point(self._target.bounds, x, y)
        units = getattr(quartz, "kCGScrollEventUnitLine", 1)
        event = quartz.CGEventCreateScrollWheelEvent(None, units, 2, dy, dx)
        set_location = getattr(quartz, "CGEventSetLocation", None)
        if callable(set_location):
            set_location(event, (px, py))
        self._post(event, restore=False)

    # ---------- 辅助功能（AX） ----------

    def _ax_element_pid(self, ax: Any, element: Any) -> int | None:
        try:
            result = ax.AXUIElementGetPid(element, None)
        except Exception as exc:
            logger.debug("读取 AX 元素 pid 失败: %s", exc)
            return None
        values = result if isinstance(result, tuple) else (result,)
        for value in reversed(values):
            if isinstance(value, int) and value > 0:
                return value
        return None

    def _ax_copy(self, ax: Any, element: Any, attribute: str) -> Any:
        try:
            result = ax.AXUIElementCopyAttributeValue(element, attribute, None)
        except Exception:
            return None
        if isinstance(result, tuple) and len(result) == 2:
            error, value = result
            return value if error == 0 else None
        return None

    def _ax_actions(self, ax: Any, element: Any) -> tuple[Any, ...]:
        try:
            result = ax.AXUIElementCopyActionNames(element, None)
        except Exception:
            return ()
        if isinstance(result, tuple) and len(result) == 2:
            error, actions = result
            if error == 0 and actions is not None:
                return tuple(actions)
        return ()

    def _ax_role(self, ax: Any, element: Any) -> tuple[str, str]:
        role = self._ax_copy(ax, element, "AXRole")
        subrole = self._ax_copy(ax, element, "AXSubrole")
        return (
            role if isinstance(role, str) else "",
            subrole if isinstance(subrole, str) else "",
        )

    def _ax_text_value(self, ax: Any, element: Any) -> str:
        value = self._ax_copy(ax, element, "AXValue")
        return value if isinstance(value, str) else ""

    def _ax_focused_element(self, ax: Any) -> Any:
        if self._target is None:
            return None
        try:
            app = ax.AXUIElementCreateApplication(self._target.pid)
        except Exception:
            return None
        if app is None:
            return None
        element = self._ax_copy(ax, app, "AXFocusedUIElement")
        if element is None:
            return None
        pid = self._ax_element_pid(ax, element)
        if pid is not None and pid != self._target.pid:
            return None
        return element

    def _ax_element_at(self, ax: Any, px: float, py: float) -> Any:
        if self._target is None:
            return None
        try:
            error, element = ax.AXUIElementCopyElementAtPosition(
                ax.AXUIElementCreateSystemWide(), px, py, None
            )
        except Exception:
            return None
        if error != 0 or element is None:
            return None
        # 命中的元素必须属于绑定的进程：别的窗口盖在目标上时不能误按别人的按钮。
        if self._ax_element_pid(ax, element) != self._target.pid:
            return None
        return element

    def _ax_focus(self, ax: Any, element: Any) -> bool:
        try:
            return bool(ax.AXUIElementSetAttributeValue(element, "AXFocused", True) == 0)
        except Exception:
            return False

    def _ax_wait_insert(
        self,
        ax: Any,
        element: Any,
        before: str,
        text: str,
        *,
        require_count_increase: bool,
    ) -> bool:
        deadline = time.monotonic() + 0.2
        while True:
            after = self._ax_text_value(ax, element)
            if did_ax_insert(text, before, after, require_count_increase=require_count_increase):
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.01)

    def _ax_type(self, value: str) -> bool:
        """把文字写进当前聚焦输入框；返回 False 表示可以安全回退到键盘事件。"""
        if not value:
            return False
        ax = _ax()
        if ax is None or self._target is None or not ax.AXIsProcessTrusted():
            return False
        focused = self._ax_focused_element(ax)
        if focused is None:
            return False
        role, subrole = self._ax_role(ax, focused)
        if is_secure_field(role, subrole):
            if self.secure_guard:
                raise RuntimeError("目标输入框是密码/安全字段，已拒绝输入")
            return False
        if not is_text_field(role, subrole):
            return False
        try:
            before = self._ax_text_value(ax, focused)
            selected_err = ax.AXUIElementSetAttributeValue(focused, "AXSelectedText", value)
            if selected_err == 0 and self._ax_wait_insert(
                ax, focused, before, value, require_count_increase=False
            ):
                return True
            next_value = (
                value
                if before in ("\n", "\r\n") and not value.startswith("\n")
                else before + value
            )
            value_err = ax.AXUIElementSetAttributeValue(focused, "AXValue", next_value)
            if value_err == 0 and self._ax_wait_insert(
                ax, focused, before, value, require_count_increase=True
            ):
                return True
            if selected_err == 0 or value_err == 0:
                raise RuntimeError(
                    "AX 文本写入未通过回读校验；为避免重复输入已停止（可改用 post=global）"
                )
            return False
        except RuntimeError:
            raise
        except Exception as exc:
            logger.debug("AX 文本输入失败（回退键盘事件）: %s", exc)
            return False

    def _ax_confirm(self, name: str) -> bool:
        action = {
            "return": "AXConfirm",
            "enter": "AXConfirm",
            "escape": "AXCancel",
            "esc": "AXCancel",
        }.get(name)
        if action is None:
            return False
        ax = _ax()
        if ax is None or self._target is None or not ax.AXIsProcessTrusted():
            return False
        focused = self._ax_focused_element(ax)
        if focused is None or action not in self._ax_actions(ax, focused):
            return False
        try:
            return bool(ax.AXUIElementPerformAction(focused, action) == 0)
        except Exception as exc:
            logger.debug("AX %s 失败（回退键盘事件）: %s", action, exc)
            return False

    def _ax_press(self, x: float, y: float) -> bool:
        """在目标窗口的这个位置找可操作元素并按下 —— 不移动鼠标、不抢焦点。

        文本输入框优先聚焦；按钮沿父链找最近的 AXPress。元素必须属于绑定进程。
        """
        ax = _ax()
        if ax is None or self._target is None or not ax.AXIsProcessTrusted():
            return False
        px, py = window_point(self._target.bounds, x, y)
        element = self._ax_element_at(ax, px, py)
        if element is None:
            return False
        try:
            role, subrole = self._ax_role(ax, element)
            if self.secure_guard and is_secure_field(role, subrole):
                return False
            if is_text_field(role, subrole) and self._ax_focus(ax, element):
                return True
            current = element
            for _ in range(5):
                actions = self._ax_actions(ax, current)
                if actions and "AXPress" in actions:
                    return bool(ax.AXUIElementPerformAction(current, "AXPress") == 0)
                parent = self._ax_copy(ax, current, "AXParent")
                if parent is None:
                    return False
                current = parent
            return False
        except Exception as exc:
            logger.debug("AX 点击失败（回退鼠标事件）: %s", exc)
            return False

    def press(self, name: str) -> None:
        """按键或组合键（如 cmd+space、cmd+shift+z）。"""
        modifiers, key = parse_mac_combo(name)
        quartz = _quartz()
        assert quartz is not None
        self._refresh_geometry()
        if not modifiers and self.strategy in ("auto", "ax") and self._ax_confirm(key):
            return
        flags = 0
        for modifier in modifiers:
            flags |= MAC_MODIFIER_FLAGS[modifier]
        modifier_codes = [MAC_KEYS[modifier] for modifier in modifiers]
        set_flags = getattr(quartz, "CGEventSetFlags", None)
        active_flags = 0
        for modifier, code in zip(modifiers, modifier_codes, strict=True):
            active_flags |= MAC_MODIFIER_FLAGS[modifier]
            event = quartz.CGEventCreateKeyboardEvent(None, code, True)
            if callable(set_flags) and active_flags:
                set_flags(event, active_flags)
            self._post(event, restore=False)
        code = MAC_KEYS[key]
        for down in (True, False):
            event = quartz.CGEventCreateKeyboardEvent(None, code, down)
            if callable(set_flags) and flags:
                set_flags(event, flags)
            self._post(event, restore=not down)
        for code in reversed(modifier_codes):
            event = quartz.CGEventCreateKeyboardEvent(None, code, False)
            if callable(set_flags) and flags:
                set_flags(event, flags)
            self._post(event, restore=False)

    def text(self, value: str) -> None:
        quartz = _quartz()
        assert quartz is not None
        self._refresh_geometry()
        if self.strategy in ("auto", "ax") and self._ax_type(value):
            return
        for char in value:
            event = quartz.CGEventCreateKeyboardEvent(None, 0, True)
            quartz.CGEventKeyboardSetUnicodeString(event, len(char), char)
            self._post(event)
            up = quartz.CGEventCreateKeyboardEvent(None, 0, False)
            quartz.CGEventKeyboardSetUnicodeString(up, len(char), char)
            self._post(up)
            time.sleep(0.01)

    def close(self) -> None:
        self._target = None
        self._target_pid = 0
        self._target_started_at = None
        super().close()


# macOS 虚拟键码（kVK_*）：按键名与安卓/iOS 尽量统一
MAC_KEYS: dict[str, int] = {
    "enter": 36,
    "return": 36,
    "tab": 48,
    "space": 49,
    "delete": 51,
    "escape": 53,
    "esc": 53,
    "left": 123,
    "right": 124,
    "down": 125,
    "up": 126,
    "home": 115,
    "end": 119,
    "pageup": 116,
    "pagedown": 121,
    "f1": 122,
    "f2": 120,
    "f3": 99,
    "f4": 118,
    "f5": 96,
    "f6": 97,
    "f7": 98,
    "f8": 100,
    "f9": 101,
    "f10": 109,
    "f11": 103,
    "f12": 111,
    # 组合键常用修饰（按下再抬起）
    "cmd": 55,
    "command": 55,
    "shift": 56,
    "capslock": 57,
    "option": 58,
    "alt": 58,
    "ctrl": 59,
    "control": 59,
}

# ANSI 字母/数字/常用符号键码（kVK_*），供快捷键与组合键使用。
MAC_KEYS.update(
    {
        "a": 0,
        "s": 1,
        "d": 2,
        "f": 3,
        "h": 4,
        "g": 5,
        "z": 6,
        "x": 7,
        "c": 8,
        "v": 9,
        "b": 11,
        "q": 12,
        "w": 13,
        "e": 14,
        "r": 15,
        "y": 16,
        "t": 17,
        "1": 18,
        "2": 19,
        "3": 20,
        "4": 21,
        "6": 22,
        "5": 23,
        "=": 24,
        "9": 25,
        "7": 26,
        "-": 27,
        "8": 28,
        "0": 29,
        "]": 30,
        "o": 31,
        "u": 32,
        "[": 33,
        "i": 34,
        "p": 35,
        "l": 37,
        "j": 38,
        "'": 39,
        "k": 40,
        ";": 41,
        "\\": 42,
        ",": 43,
        "/": 44,
        "n": 45,
        "m": 46,
        ".": 47,
        "`": 50,
    }
)

MAC_MODIFIERS: frozenset[str] = frozenset({"cmd", "command", "shift", "option", "alt", "ctrl", "control"})
MAC_MODIFIER_FLAGS: dict[str, int] = {
    "cmd": 1 << 20,
    "command": 1 << 20,
    "shift": 1 << 17,
    "option": 1 << 19,
    "alt": 1 << 19,
    "ctrl": 1 << 18,
    "control": 1 << 18,
}


def parse_mac_combo(name: str) -> tuple[list[str], str]:
    """Parse ``cmd+shift+z`` (or a single key) into modifiers and the main key."""
    raw = (name or "").strip().lower()
    parts = [part.strip() for part in raw.split("+") if part.strip()]
    if not parts:
        raise ValueError(f"macOS 不支持的按键: {name}")
    if len(parts) == 1:
        key = parts[0]
        if key not in MAC_KEYS:
            raise ValueError(f"macOS 不支持的按键: {name}（支持: {', '.join(sorted(MAC_KEYS))}）")
        return [], key
    *modifiers, key = parts
    if any(modifier not in MAC_MODIFIERS for modifier in modifiers) or key not in MAC_KEYS or key in MAC_MODIFIERS:
        raise ValueError(f"macOS 不支持的按键: {name}（支持: {', '.join(sorted(MAC_KEYS))}）")
    return modifiers, key
