"""Windows 窗口控制器的桌面应用模式（strategy=uia）。"""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.devices import windows
from gamepilot.devices.windows import WindowsWindowController, WinWindow, client_point


def make_window(**patch: Any) -> WinWindow:
    base: dict[str, Any] = {
        "hwnd": 10,
        "pid": 100,
        "process": "Editor.exe",
        "title": "文档",
        "class_name": "Notepad",
        "left": 0,
        "top": 0,
        "width": 800,
        "height": 600,
        "client_left": 20,
        "client_top": 30,
        "client_width": 800,
        "client_height": 600,
    }
    base.update(patch)
    return WinWindow(**base)


def make_controller(*, strategy: str = "uia", post: str = "sync") -> WindowsWindowController:
    controller = WindowsWindowController(hwnd=10, strategy=strategy, post=post)
    controller._target = make_window()
    controller._target_pid = 100
    controller._target_start_time = None
    return controller


def patch_target(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(windows, "_api", lambda: object())
    monkeypatch.setattr(windows, "_window_info", lambda _hwnd, _api: make_window())


def test_semantic_click_uses_uia_at_screen_point(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_target(monkeypatch)
    captured: dict[str, Any] = {}

    def fake_click(hwnd: int, *, screen_x: float, screen_y: float) -> bool:
        captured.update(hwnd=hwnd, screen_x=screen_x, screen_y=screen_y)
        return True

    monkeypatch.setattr(windows.win32_uia, "click_point", fake_click)
    controller = make_controller()
    px, py = client_point(controller._target, 0.5, 0.5)

    assert controller.semantic_click(0.5, 0.5) is True
    assert captured == {"hwnd": 10, "screen_x": 20 + px, "screen_y": 30 + py}


def test_semantic_click_disabled_for_classic_or_long_press(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        windows.win32_uia,
        "click_point",
        lambda *_args, **_kwargs: pytest.fail("不应该调用 UIA"),
    )
    assert make_controller(strategy="classic").semantic_click(0.5, 0.5) is False
    assert make_controller().semantic_click(0.5, 0.5, 0.8) is False


def test_text_prefers_uia_value_pattern(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_target(monkeypatch)
    captured: dict[str, Any] = {}

    def fake_type(hwnd: int, pid: int, value: str, *, secure_guard: bool) -> bool:
        captured.update(hwnd=hwnd, pid=pid, value=value, secure_guard=secure_guard)
        return True

    monkeypatch.setattr(windows.win32_uia, "type_text", fake_type)
    controller = make_controller()
    monkeypatch.setattr(
        controller,
        "_deliver_message",
        lambda *_args, **_kwargs: pytest.fail("UIA 已处理，不应再发键盘消息"),
    )

    controller.text("你好")

    assert captured == {"hwnd": 10, "pid": 100, "value": "你好", "secure_guard": True}


def test_background_window_text_also_tries_safe_uia_first(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_target(monkeypatch)
    monkeypatch.setattr(windows.win32_uia, "type_text", lambda *_a, **_kw: True)
    controller = make_controller(strategy="classic", post="sync")
    monkeypatch.setattr(
        controller,
        "_deliver_message",
        lambda *_args, **_kwargs: pytest.fail("UIA 已写入，不应再发 WM_CHAR"),
    )

    controller.text("早上好")


def test_text_uia_security_error_propagates(monkeypatch: pytest.MonkeyPatch) -> None:
    patch_target(monkeypatch)

    def deny(*_args: Any, **_kwargs: Any) -> bool:
        raise RuntimeError("目标输入框是密码/安全字段，已拒绝输入")

    monkeypatch.setattr(
        windows.win32_uia,
        "type_text",
        deny,
    )
    controller = make_controller()
    monkeypatch.setattr(
        controller,
        "_deliver_message",
        lambda *_args, **_kwargs: pytest.fail("安全字段拒绝后不应回退键盘"),
    )

    with pytest.raises(RuntimeError, match="密码"):
        controller.text("secret")
