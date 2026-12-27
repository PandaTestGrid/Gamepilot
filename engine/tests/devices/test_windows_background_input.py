"""Background window input never falls back to SendInput, cursor or focus changes."""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.devices import windows
from gamepilot.devices.windows import WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE

from .test_windows_uia_controller import make_controller, patch_target


def test_background_click_and_swipe_post_only_to_target(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    patch_target(monkeypatch)
    controller = make_controller(strategy="classic", post="message")
    monkeypatch.setattr(controller, "_key_window", lambda _api: 10)
    assert not controller.cursor_follow
    mouse: list[tuple[Any, ...]] = []
    monkeypatch.setattr(
        controller,
        "_send_mouse_message",
        lambda api, message, x, y, wparam=0, *, post=None: mouse.append(
            (message, x, y, wparam, post or controller.post)
        ),
    )
    monkeypatch.setattr(
        controller, "_ensure_foreground", lambda *_args: pytest.fail("不得抢占前台")
    )
    monkeypatch.setattr(
        controller, "_send_global", lambda *_args, **_kwargs: pytest.fail("不得调用 SendInput")
    )
    monkeypatch.setattr(
        windows.win32_uia,
        "click_point",
        lambda *_args, **_kwargs: pytest.fail("后台点击不得走可能抢焦点的 UIA"),
    )

    controller.click(0.2, 0.3, duration=0.01)
    assert [event[0] for event in mouse[-3:]] == [
        WM_MOUSEMOVE,
        WM_LBUTTONDOWN,
        WM_LBUTTONUP,
    ]
    assert all(event[-1] == "message" for event in mouse)

    mouse.clear()
    controller.swipe(0.1, 0.2, 0.4, 0.5, duration=0.05)
    assert mouse[0][0] == WM_MOUSEMOVE
    assert mouse[1][0] == WM_LBUTTONDOWN
    assert mouse[-2][0] == WM_MOUSEMOVE
    assert mouse[-1][0] == WM_LBUTTONUP
    assert all(event[-1] == "message" for event in mouse)


def test_background_text_prefers_safe_uia_without_activating_window(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    patch_target(monkeypatch)
    controller = make_controller(strategy="classic", post="message")
    monkeypatch.setattr(controller, "_key_window", lambda _api: 10)
    keys: list[tuple[int, bool, str | None]] = []
    chars: list[tuple[int, str | None]] = []
    monkeypatch.setattr(
        controller,
        "_post_key_message",
        lambda _api, vk, up, *, post=None: keys.append((vk, up, post or controller.post)),
    )
    monkeypatch.setattr(
        controller,
        "_deliver_message",
        lambda _api, _hwnd, message, unit, _lparam, *, post=None: chars.append((unit, post or controller.post)),
    )
    monkeypatch.setattr(
        controller, "_ensure_foreground", lambda *_args: pytest.fail("不得抢占焦点")
    )
    typed: list[tuple[int, str]] = []
    monkeypatch.setattr(
        windows.win32_uia,
        "type_text",
        lambda _hwnd, _pid, value, **_kw: typed.append((10, value)) or True,
    )

    controller.press("home")
    controller.text("AB")

    assert [item[1:] for item in keys] == [(False, "message"), (True, "message")]
    assert typed == [(10, "AB")]
    assert chars == []


def test_background_text_falls_back_to_messages_when_uia_does_not_match(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    patch_target(monkeypatch)
    controller = make_controller(strategy="classic", post="message")
    monkeypatch.setattr(controller, "_key_window", lambda _api: 10)
    chars: list[tuple[int, str | None]] = []
    monkeypatch.setattr(windows.win32_uia, "type_text", lambda *_args, **_kwargs: False)
    monkeypatch.setattr(
        controller,
        "_deliver_message",
        lambda _api, _hwnd, _message, unit, _lparam, *, post=None: chars.append(
            (unit, post or controller.post)
        ),
    )
    monkeypatch.setattr(
        controller, "_ensure_foreground", lambda *_args: pytest.fail("不得抢占焦点")
    )

    controller.text("AB")

    assert chars == [(ord("A"), "message"), (ord("B"), "message")]
