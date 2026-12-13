"""iOS replay uses owner-scoped single touch without Android key events."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.graph import Graph
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.sessions.device import DeviceSession

OWNER = "manual:00000000-0000-4000-8000-000000000001"
OTHER = "manual:00000000-0000-4000-8000-000000000002"


class IosTouchController(SyntheticController):
    scheme = "iOS"

    def __init__(self) -> None:
        super().__init__()
        self.touches: list[tuple[str, float, float]] = []
        self.fail_up = False

    def touch(self, phase: str, x: float, y: float) -> None:
        self.touches.append((phase, x, y))
        if phase == "up" and self.fail_up:
            raise ConnectionError("HID unavailable")


@pytest.fixture
def session(tmp_path: Path) -> Any:
    controller = IosTouchController()
    controller.connect()
    Graph.from_dict({"flow": {"steps": []}}, str(tmp_path)).save(str(tmp_path / "graph.json"))
    instance = DeviceSession("ios:fake", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)
    yield instance
    controller.fail_up = False
    instance.stop()


def touch(phase: str, pointer: int = 0, x: float = 0.2) -> dict[str, Any]:
    return {"type": "touch", "phase": phase, "pointerId": pointer, "x": x, "y": 0.3}


def test_single_contact_replay_preserves_final_coordinates(session: Any) -> None:
    session.realtime_input(OWNER, touch("down", 1))
    session.realtime_input(OWNER, touch("move", 1, 0.5))
    session.realtime_input(OWNER, touch("up", 1, 0.8))
    assert session.controller.touches == [("down", 0.2, 0.3), ("move", 0.5, 0.3), ("move", 0.8, 0.3), ("up", 0.8, 0.3)]
    assert not session._manual_touch


def test_release_is_owner_scoped_and_idempotent(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, {"type": "release"})
    assert session._manual_touch
    session.realtime_input(OWNER, {"type": "release"})
    session.realtime_input(OWNER, {"type": "release"})
    assert session.controller.touches[-1] == ("up", 0.2, 0.3)
    assert not session._manual_touch


def test_second_contact_rejected_without_releasing_first(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    with pytest.raises(ValueError, match="上限 1"):
        session.realtime_input(OTHER, touch("down"))
    assert session.controller.touches == [("down", 0.2, 0.3)]
    assert session._manual_touch


def test_global_release_uses_ios_adapter_and_can_retry_failed_up(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.controller.fail_up = True
    with pytest.raises(ConnectionError):
        session.release_realtime()
    assert session._realtime_touches
    session.controller.fail_up = False
    session.release_realtime()
    assert not session._realtime_touches
    assert not session._manual_touch


def test_legacy_and_realtime_gestures_cannot_overlap(session: Any) -> None:
    from gamepilot.core.bezier_trajectory import ActionDeferredError

    session.touch("down", 0.1, 0.2)
    with pytest.raises(ActionDeferredError):
        session.realtime_input(OWNER, touch("down"))
    session.touch("up", 0.1, 0.2)
    session.realtime_input(OWNER, touch("down"))
    with pytest.raises(ActionDeferredError):
        session.touch("down", 0.1, 0.2)
    session.release_realtime()
    assert not session._manual_touch


def test_native_keys_rejected_without_device_input(session: Any) -> None:
    with pytest.raises(RuntimeError, match="原生键盘"):
        session.realtime_input(OWNER, {"type": "key", "phase": "down", "keycode": 29})
    assert not session.controller.touches
