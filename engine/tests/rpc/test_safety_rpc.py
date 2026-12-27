"""全局输入监听 → 急停/用户接管通知。"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.core.user_input import UserInputEvent
from gamepilot.rpc import safety


class FakeMonitor:
    def __init__(self, on_event: Any) -> None:
        self.on_event = on_event
        self.started = False

    def start(self) -> bool:
        self.started = True
        return True


class FakeServer:
    def __init__(self) -> None:
        self.sessions = SimpleNamespace(sessions={})
        self.notifications: list[tuple[str, dict[str, Any]]] = []

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self.notifications.append((method, params))


def install_with_fake_monitor(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[FakeServer, FakeMonitor]:
    captured: dict[str, FakeMonitor] = {}

    def create(on_event: Any) -> FakeMonitor:
        monitor = FakeMonitor(on_event)
        captured["monitor"] = monitor
        return monitor

    monkeypatch.setattr("gamepilot.devices.input_tap.create_input_monitor", create)
    monkeypatch.setattr(
        safety,
        "interrupt_foreground_sessions",
        lambda *_args, **_kwargs: {
            "workflows": [],
            "policy": [],
            "jev": [],
            "backgroundTasks": 0,
            "aiChats": 0,
        },
    )
    server = FakeServer()
    assert safety.install(server) is captured["monitor"]  # type: ignore[arg-type]
    return server, captured["monitor"]


def test_escape_twice_emits_stop(monkeypatch: pytest.MonkeyPatch) -> None:
    server, monitor = install_with_fake_monitor(monkeypatch)
    monkeypatch.setattr(
        safety,
        "stop_all_activities",
        lambda *_args, **_kwargs: {
            "workflows": [],
            "policy": ["dev-1"],
            "jev": [],
            "backgroundTasks": 1,
            "aiChats": 0,
        },
    )

    monitor.on_event(UserInputEvent(kind="key_down", escape=True, t=0.0))
    assert server.notifications == []
    monitor.on_event(UserInputEvent(kind="key_down", escape=True, t=0.5))

    assert [method for method, _params in server.notifications] == ["safety.stop"]
    method, params = server.notifications[0]
    assert method == "safety.stop"
    assert params["reason"] == "esc2"
    assert params["stopped"]["policy"] == ["dev-1"]


@pytest.mark.parametrize("kind", ["key_down", "mouse_down"])
def test_user_input_emits_interrupt(monkeypatch: pytest.MonkeyPatch, kind: str) -> None:
    server, monitor = install_with_fake_monitor(monkeypatch)
    monkeypatch.setattr(
        safety,
        "interrupt_foreground_sessions",
        lambda *_args, **_kwargs: {
            "workflows": [{"deviceId": "dev-1", "root": "/p/前台"}],
            "policy": [],
            "jev": [],
            "backgroundTasks": 0,
            "aiChats": 0,
        },
    )

    monitor.on_event(UserInputEvent(kind=kind, t=0.0))

    assert [method for method, _params in server.notifications] == ["safety.interrupt"]
    assert server.notifications[0][1]["stopped"]["workflows"] == [{"deviceId": "dev-1", "root": "/p/前台"}]


def test_pointer_takeover_is_scoped_and_ignores_stale_moves(monkeypatch: pytest.MonkeyPatch) -> None:
    server, monitor = install_with_fake_monitor(monkeypatch)
    stopped: list[str] = []
    session = SimpleNamespace(
        controller=SimpleNamespace(agent_pointer=SimpleNamespace(owner="active")),
        take_over_pointer=lambda: stopped.append("active"),
    )
    server.sessions.sessions["win"] = session
    monitor.on_event(UserInputEvent(kind="mouse_down", pointer_session="previous"))
    for t in (1.0, 1.02):
        monitor.on_event(UserInputEvent(kind="mouse_move", t=t, pointer_session="active"))
    assert not stopped
    monitor.on_event(UserInputEvent(kind="mouse_move", t=1.04, pointer_session="active"))
    assert stopped == ["active"]


def test_push_to_talk_chord_emits_voice_notifications(monkeypatch: pytest.MonkeyPatch) -> None:
    server, monitor = install_with_fake_monitor(monkeypatch)

    for key in ("ctrl", "alt", "space"):
        monitor.on_event(UserInputEvent(kind="key_down", key=key, t=0.0))
    monitor.on_event(UserInputEvent(kind="key_up", key="space", t=0.5))

    voice = [params for method, params in server.notifications if method == "voice.ptt"]
    assert [item["state"] for item in voice] == ["down", "up"]
