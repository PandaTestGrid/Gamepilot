"""Windows 输入通道：SendInput / 窗口消息原语 + 前台/焦点/光标保存恢复。

从 `windows.py` 拆出（纯搬移：SendInput/SendMessage 参数、坐标换算、DPI、焦点保存/
恢复语义、错误文案逐字不变）。这里只放「原语」：

- SendInput 原语：`screen_abs`（虚拟桌面绝对坐标）、`send_global`、`send_key_global`；
- 窗口消息原语：`deliver_message`（sync=SendMessageTimeout / message=PostMessage）、
  `send_mouse_message`（投给命中的最深子窗口）、`post_key_message`；
- 焦点/光标原语：`is_foreground`、`ensure_foreground`、`restore_previous_focus`、
  `restore_cursor`；
- 文本输入的 UTF-16 码元拆分 `_utf16_units`。

**高层编排留在 `WindowsWindowController`**（touch/press/text 的 post 策略、何时激活/
还原、手势状态、错误提示），因为那部分要读控制器的 `post/activate/restore_cursor` 配置
与目标窗口状态；本模块只接收调用方明确传入的参数。
"""

from __future__ import annotations

import ctypes
import logging
import time

from ..core.user_input import INPUT_EVENT_TAG
from .win32_api import (
    _INPUT,
    _KEYBDINPUT,
    _MOUSEINPUT,
    _POINT,
    INPUT_KEYBOARD,
    INPUT_MOUSE,
    KEYEVENTF_KEYUP,
    KEYEVENTF_UNICODE,
    MOUSEEVENTF_ABSOLUTE,
    MOUSEEVENTF_VIRTUALDESK,
    SEND_MESSAGE_TIMEOUT_MS,
    SM_CXVIRTUALSCREEN,
    SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN,
    SM_YVIRTUALSCREEN,
    SMTO_ABORTIFHUNG,
    SW_RESTORE,
    SW_SHOW,
    SWP_NOMOVE,
    SWP_NOSIZE,
    SWP_SHOWWINDOW,
    VK_MENU,
    WM_KEYDOWN,
    WM_KEYUP,
    WM_MOUSEWHEEL,
    WinWindow,
    _Api,
    _deepest_child,
)

logger = logging.getLogger("gamepilot.devices.windows")


def is_foreground(api: _Api, hwnd: int) -> bool:
    return int(api.user32.GetForegroundWindow() or 0) == hwnd


def ensure_foreground(api: _Api, window: WinWindow, *, activate: bool) -> None:
    """SendInput 会发给前台窗口：先把目标切到前台，切不过去就报错（不能点错地方）。

    Windows 的 `SetForegroundWindow` 对后台进程有限制（"前台锁"）。这里按可靠性
    依次尝试：`SwitchToThisWindow` → AttachThreadInput + SetForegroundWindow →
    模拟一次 Alt 键（把自己的输入算成"用户最近输入"，解锁前台切换）→
    SetWindowPos 置顶。全失败才报错，错误里给出可执行的替代方案。
    """
    hwnd = window.hwnd
    if is_foreground(api, hwnd):
        return
    if not activate:
        raise RuntimeError("目标不在前台且已禁用激活，已停止系统输入")
    if api.user32.IsIconic(hwnd):
        api.user32.ShowWindow(hwnd, SW_RESTORE)
    title = window.title or window.process

    # 1) 未文档化但广泛可用：直接切到目标窗口（很多情况下比 SetForegroundWindow 宽松）
    try:
        api.user32.SwitchToThisWindow(hwnd, True)
    except Exception as exc:  # pragma: no cover - 老系统
        logger.debug("SwitchToThisWindow 失败: %s", exc)
    time.sleep(0.03)
    if is_foreground(api, hwnd):
        return

    # 2) 附加输入线程 + SetForegroundWindow（经典组合）
    current_tid = int(api.kernel32.GetCurrentThreadId())
    target_tid = int(api.user32.GetWindowThreadProcessId(hwnd, None))
    attached = False
    try:
        if current_tid and target_tid:
            attached = bool(api.user32.AttachThreadInput(current_tid, target_tid, True))
        api.user32.BringWindowToTop(hwnd)
        api.user32.SetForegroundWindow(hwnd)
        api.user32.SetFocus(hwnd)
    finally:
        if attached:
            api.user32.AttachThreadInput(current_tid, target_tid, False)
    time.sleep(0.03)
    if is_foreground(api, hwnd):
        return

    # 3) 模拟一次 Alt：系统把我们的进程算成"最近有输入"，随后允许前台切换
    try:
        send_key_global(api, VK_MENU, up=False)
        send_key_global(api, VK_MENU, up=True)
        api.user32.SetForegroundWindow(hwnd)
        time.sleep(0.05)
    except Exception as exc:  # pragma: no cover - SendInput 被安全软件拦
        logger.debug("Alt 键解锁前台失败: %s", exc)
    if is_foreground(api, hwnd):
        return

    # 4) 置顶（不移动/不缩放）后再切前台
    api.user32.ShowWindow(hwnd, SW_SHOW)
    api.user32.SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW)
    api.user32.SetForegroundWindow(hwnd)
    time.sleep(0.03)
    if is_foreground(api, hwnd):
        return

    raise RuntimeError(
        f"没能把窗口「{title}」切到前台，为避免点到别的窗口已中止。"
        "手动点一下目标窗口再试；或改用 `post=message`（后台消息，不抢焦点；"
        "部分游戏不响应）；若目标以管理员运行，请用管理员身份运行 GamePilot"
    )


def screen_abs(api: _Api, screen_x: int, screen_y: int) -> tuple[int, int]:
    vx = int(api.user32.GetSystemMetrics(SM_XVIRTUALSCREEN))
    vy = int(api.user32.GetSystemMetrics(SM_YVIRTUALSCREEN))
    vw = max(1, int(api.user32.GetSystemMetrics(SM_CXVIRTUALSCREEN)))
    vh = max(1, int(api.user32.GetSystemMetrics(SM_CYVIRTUALSCREEN)))
    nx = round((screen_x - vx) * 65535 / max(1, vw - 1))
    ny = round((screen_y - vy) * 65535 / max(1, vh - 1))
    return max(0, min(65535, nx)), max(0, min(65535, ny))


def send_global(
    api: _Api,
    flags: int,
    screen: tuple[int, int] | None = None,
    *,
    mouse_data: int = 0,
) -> None:
    entry = _INPUT()
    entry.type = INPUT_MOUSE
    entry.union.mi = _MOUSEINPUT(
        dx=0,
        dy=0,
        mouseData=mouse_data,
        dwFlags=flags,
        time=0,
        dwExtraInfo=INPUT_EVENT_TAG,
    )
    if screen is not None:
        abs_x, abs_y = screen_abs(api, screen[0], screen[1])
        entry.union.mi.dx = abs_x
        entry.union.mi.dy = abs_y
        entry.union.mi.dwFlags = flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
    sent = int(api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT)))
    if sent != 1:
        raise RuntimeError(f"SendInput 失败（错误码 {ctypes.get_last_error()}）")


def confirm_mouse_landing(api: _Api, hwnd: int, screen: tuple[int, int]) -> None:
    """SendInput 只确认入队；在按下前排除焦点丢失和游戏锁定鼠标。"""
    point = _POINT()
    if not api.user32.GetCursorPos(ctypes.byref(point)):
        raise RuntimeError("无法读取系统鼠标位置，未发送点击")
    if not is_foreground(api, hwnd):
        raise RuntimeError("目标不在前台，未发送点击")
    # 虚拟桌面绝对坐标换算允许少量像素舍入误差。
    if max(abs(point.x - screen[0]), abs(point.y - screen[1])) > 2:
        raise RuntimeError("鼠标未到达目标，未发送点击（可能被游戏锁定或被移动）")


def send_key_global(api: _Api, vk: int, up: bool) -> None:
    entry = _INPUT()
    entry.type = INPUT_KEYBOARD
    entry.union.ki = _KEYBDINPUT(
        wVk=vk,
        wScan=int(api.user32.MapVirtualKeyW(vk, 0)),
        dwFlags=KEYEVENTF_KEYUP if up else 0,
        time=0,
        dwExtraInfo=INPUT_EVENT_TAG,
    )
    sent = int(api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT)))
    if sent != 1:
        raise RuntimeError(f"SendInput 键盘事件失败（错误码 {ctypes.get_last_error()}）")


def send_unicode_global(api: _Api, unit: int) -> None:
    """一个 UTF-16 码元配对发送；不得把系统拒绝输入当作成功。"""
    entry = _INPUT()
    entry.type = INPUT_KEYBOARD
    entry.union.ki = _KEYBDINPUT(wVk=0, wScan=unit, time=0, dwExtraInfo=INPUT_EVENT_TAG)
    for flags in (KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP):
        entry.union.ki.dwFlags = flags
        if api.user32.SendInput(1, ctypes.byref(entry), ctypes.sizeof(_INPUT)) != 1:
            raise RuntimeError(f"SendInput 文字事件失败（错误码 {ctypes.get_last_error()}）")


def deliver_message(api: _Api, hwnd: int, message: int, wparam: int, lparam: int, *, post: str) -> None:
    """按当前通道投递一条窗口消息：sync = SendMessageTimeout，message = PostMessage。"""
    if post == "sync":
        result = ctypes.c_size_t(0)
        delivered = api.user32.SendMessageTimeoutW(
            hwnd,
            message,
            wparam,
            lparam,
            SMTO_ABORTIFHUNG,
            SEND_MESSAGE_TIMEOUT_MS,
            ctypes.byref(result),
        )
        if not delivered:
            raise RuntimeError(
                f"SendMessageTimeout 失败（hwnd=0x{hwnd:X}，错误码 {ctypes.get_last_error()}）；"
                f"目标 {SEND_MESSAGE_TIMEOUT_MS}ms 内没有响应（卡死/权限更高）；"
                "可以换「后台·纯消息」或「前台」模式"
            )
        return
    if not api.user32.PostMessageW(hwnd, message, wparam, lparam):
        raise RuntimeError(
            f"PostMessage 失败（hwnd=0x{hwnd:X}，错误码 {ctypes.get_last_error()}）；"
            "目标可能以更高权限运行，试试用管理员运行 GamePilot"
        )


def send_mouse_message(
    api: _Api,
    target_hwnd: int,
    message: int,
    screen_x: int,
    screen_y: int,
    wparam: int = 0,
    *,
    post: str,
) -> None:
    """把鼠标消息投给屏幕点下**真正接收输入的子窗口**（坐标换算成该窗口客户区）。"""
    hwnd, x, y = _deepest_child(api, target_hwnd, screen_x, screen_y)
    lparam = ((y & 0xFFFF) << 16) | (x & 0xFFFF)
    deliver_message(api, hwnd, message, wparam, lparam, post=post)


def send_wheel_message(
    api: _Api,
    target_hwnd: int,
    screen_x: int,
    screen_y: int,
    wheel_delta: int,
    *,
    post: str,
) -> None:
    """WM_MOUSEWHEEL 的 lParam 是屏幕坐标（不像按键消息是客户区坐标）。"""
    hwnd, _, _ = _deepest_child(api, target_hwnd, screen_x, screen_y)
    lparam = ((screen_y & 0xFFFF) << 16) | (screen_x & 0xFFFF)
    wparam = (wheel_delta & 0xFFFF) << 16
    deliver_message(api, hwnd, WM_MOUSEWHEEL, wparam, lparam, post=post)


def post_key_message(api: _Api, target_hwnd: int, vk: int, up: bool, *, post: str) -> None:
    scan = int(api.user32.MapVirtualKeyW(vk, 0))
    lparam = 0xC0000000 | (scan << 16) | 1 if up else (scan << 16) | 1
    message = WM_KEYUP if up else WM_KEYDOWN
    deliver_message(api, target_hwnd, message, vk, lparam, post=post)


def restore_previous_focus(api: _Api, previous: int, target_hwnd: int) -> None:
    """兼容模式收尾：把前台还给动作前的窗口（失败只记 debug，不打断自动化）。"""
    if not previous or not target_hwnd or previous == target_hwnd:
        return
    if not api.user32.IsWindow(previous):
        return
    try:
        api.user32.SetForegroundWindow(previous)
    except Exception as exc:  # pragma: no cover - 系统偶尔拒绝还原焦点
        logger.debug("还原前台窗口失败（继续）: %s", exc)


def restore_cursor(api: _Api, origin: tuple[int, int] | None) -> None:
    if origin is None:
        return
    api.user32.SetCursorPos(origin[0], origin[1])


def _utf16_units(value: str) -> list[int]:
    """字符串 → UTF-16 码元（代理对拆成两个，SendInput/WM_CHAR 都按码元发）。"""
    data = value.encode("utf-16-le")
    return [int.from_bytes(data[index : index + 2], "little") for index in range(0, len(data), 2)]
