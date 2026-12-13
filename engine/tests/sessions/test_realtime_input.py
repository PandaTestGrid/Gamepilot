"""Real DeviceSession + synthetic transport: no Android hardware or ADB required."""

from __future__ import annotations

import io
import json
import struct
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core.bezier_trajectory import ActionDeferredError
from gamepilot.core.flow.flow_engine import FlowEngine
from gamepilot.core.graph import Graph
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.sessions.device import DeviceSession

OWNER = "manual:00000000-0000-4000-8000-000000000001"
OTHER = "manual:00000000-0000-4000-8000-000000000002"


class RealtimeController(SyntheticController):
    scheme = "Android"

    def __init__(self) -> None:
        super().__init__()
        self.calls: list[tuple[Any, ...]] = []
        self.fail = False
        self.channel = "scrcpy"

    def key_event(self, action: str, keycode: int, repeat: int = 0, metastate: int = 0) -> None:
        self.calls.append(("key", action, keycode, repeat, metastate))
        if self.fail:
            raise ConnectionError("scrcpy disconnected")

    def scroll(self, x: float, y: float, hscroll: float, vscroll: float, buttons: int = 0) -> None:
        self.calls.append(("scroll", x, y, hscroll, vscroll, buttons))
        if self.fail:
            raise ConnectionError("scrcpy disconnected")

    def realtime_text(self, value: str) -> None:
        self.calls.append(("text", value))


@pytest.fixture()
def session(tmp_path: Path) -> Any:
    controller = RealtimeController()
    controller.connect()
    graph = Graph.from_dict(
        {
            "flow": {
                "steps": [
                    {"id": "start", "type": "manual"},
                    {"id": "down", "type": "touch", "params": {"phase": "down", "finger": 1, "x": 0.2, "y": 0.3}},
                ]
            }
        },
        str(tmp_path),
    )
    graph.save(str(tmp_path / "graph.json"))
    instance = DeviceSession("android:fake", controller, Project(root=str(tmp_path)).ensure(), lambda *_: None)
    yield instance
    instance.stop()


class RecordingControlSocket:
    """Only the transport is fake: keep production controller/signatures/validation."""

    def __init__(self) -> None:
        self.packets: list[bytes] = []
        self.closed = False
        self.fail = False

    def sendall(self, packet: bytes) -> None:
        if self.fail:
            raise BrokenPipeError("fake socket disconnected")
        assert not self.closed
        self.packets.append(packet)

    def close(self) -> None:
        self.closed = True


@pytest.fixture()
def android_session(session: Any, monkeypatch: pytest.MonkeyPatch) -> Any:
    from gamepilot.devices.android import AndroidController
    from gamepilot.devices.scrcpy import ScrcpyChannel

    channel = ScrcpyChannel("test", "adb", "server")
    channel.video_size = (101, 201)
    control = RecordingControlSocket()
    channel._control = control
    # No Android/ADB is available: only disable remote-process cleanup, never
    # target validation, pointer validation, controller delegation or serialization.
    monkeypatch.setattr(channel, "_kill_remote_server", lambda: None)
    controller = AndroidController(serial="test")
    controller._connected = True
    controller._scrcpy = channel
    session.controller.close()
    session.controller = controller
    session.engine = session._make_engine(session.graph)
    yield session, channel, control


def touch(phase: str, pointer: int = 0) -> dict[str, Any]:
    return {"type": "touch", "phase": phase, "pointerId": pointer, "x": 0.2, "y": 0.3}


def key(phase: str, code: int = 29, **extra: Any) -> dict[str, Any]:
    return {"type": "key", "phase": phase, "keycode": code, **extra}


def test_multitouch_owner_slot_allocation_and_release(session: Any) -> None:
    session.realtime_input(OWNER, touch("down", 0))
    session.realtime_input(OWNER, touch("down", 1))
    session.realtime_input(OTHER, touch("down", 0))
    assert session._realtime_touches == {(OWNER, 0): 1, (OWNER, 1): 2, (OTHER, 0): 3}
    session.realtime_input(OWNER, touch("move", 0))
    session.realtime_input(OWNER, {"type": "release"})
    assert session._realtime_touches == {(OTHER, 0): 3}
    assert session._manual_touch
    session.realtime_input(OWNER, touch("down", 0))
    assert session._realtime_touches[(OWNER, 0)] == 1
    session.realtime_input(OWNER, touch("up", 0))
    session.realtime_input(OTHER, touch("up", 0))
    assert not session._manual_touch
    session.realtime_input(OWNER, {"type": "release"})  # idempotent


def test_up_preserves_final_coordinates_without_a_prior_move(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OWNER, {"type": "touch", "phase": "up", "pointerId": 0, "x": 0.8, "y": 0.9})
    assert session.controller.pointer_events[-2:] == [
        ("move", 1, OWNER, 0.8, 0.9),
        ("up", 1, OWNER, 0.8, 0.9),
    ]


def test_pointer_limit_and_identity_do_not_reset_other_owners(session: Any) -> None:
    for pointer in range(10):
        session.realtime_input(OWNER, touch("down", pointer))
    with pytest.raises(ValueError, match="上限"):
        session.realtime_input(OTHER, touch("down"))
    with pytest.raises(ValueError, match="不属于"):
        session.realtime_input(OTHER, touch("up"))
    with pytest.raises(ValueError, match="已按下"):
        session.realtime_input(OWNER, touch("down"))
    assert len(session._realtime_touches) == 10
    assert session._manual_touch


def test_key_hold_repeat_and_cross_owner_refcount(session: Any) -> None:
    session.realtime_input(OWNER, key("down", metastate=1))
    session.realtime_input(OTHER, key("down"))
    session.realtime_input(OWNER, key("down", repeat=2, metastate=1))
    with pytest.raises(ValueError, match="repeat"):
        session.realtime_input(OWNER, key("down"))
    session.realtime_input(OWNER, {"type": "release"})
    assert session.controller.calls == [("key", "down", 29, 0, 1), ("key", "down", 29, 2, 1)]
    assert session._manual_touch
    session.realtime_input(OTHER, key("up"))
    assert session.controller.calls[-1] == ("key", "up", 29, 0, 0)
    assert not session._manual_touch


def test_parallel_media_input_and_pause_once(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    assert isinstance(session.engine, FlowEngine)
    session.engine.start()
    paused: list[bool] = []
    monkeypatch.setattr(session.engine, "pause_execution", lambda: paused.append(session._manual_touch))
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OWNER, touch("down", 1))
    session.realtime_input(OWNER, key("down"))
    session.realtime_input(OWNER, {"type": "scroll", "x": 0, "y": 1, "hscroll": -0.5, "vscroll": 1, "buttons": 1})
    session.realtime_input(OWNER, {"type": "text", "text": " 中文\n "})
    session.realtime_input(OWNER, touch("up"))
    session.realtime_input(OWNER, touch("up", 1))
    assert session._manual_touch  # keyboard remains held
    with pytest.raises(ActionDeferredError), session._automatic_input():
        pytest.fail("automatic input must be deferred")
    session.realtime_input(OWNER, key("up"))
    assert paused == [True]
    assert ("text", " 中文\n ") in session.controller.calls
    assert not session._manual_touch


def test_real_scheduled_contact_released_before_manual_down(session: Any) -> None:
    from gamepilot.core.touch_scheduler import get_touch_scheduler

    assert isinstance(session.engine, FlowEngine)
    session.engine.start()
    scheduler = get_touch_scheduler(session.controller)
    assert scheduler is not None
    automatic_owner = session.engine._touch_owner
    handle = scheduler.submit(automatic_owner, 1, [(0, "down", 0.1, 0.1)])
    assert handle.done.wait(2)
    assert handle.error is None
    assert session.controller.active_touches[1][0] == automatic_owner
    session.realtime_input(OWNER, touch("down"))
    assert session.engine.paused
    events = session.controller.pointer_events
    assert [event[0] for event in events] == ["down", "up", "down"]
    assert events[-1][1:3] == (1, OWNER)
    assert session._manual_touch


def test_concurrent_owners_share_no_slots(session: Any) -> None:
    def press(pointer: int) -> None:
        owner = OWNER if pointer < 5 else OTHER
        session.realtime_input(owner, touch("down", pointer % 5))

    with ThreadPoolExecutor(max_workers=10) as executor:
        list(executor.map(press, range(10)))
    assert len(set(session._realtime_touches.values())) == 10


def test_legacy_touch_and_realtime_do_not_collide(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    legacy: list[str] = []
    monkeypatch.setattr(session.controller, "touch", lambda phase, *_: legacy.append(phase), raising=False)
    session.touch("down", 0.2, 0.3)
    with pytest.raises(ActionDeferredError, match="legacy"):
        session.realtime_input(OWNER, touch("down"))
    assert session._manual_touch
    session.realtime_input(OWNER, {"type": "release"})
    assert session._manual_touch  # releasing a runtime must not release legacy ownership
    session.touch("up", 0.2, 0.3)
    session.realtime_input(OWNER, touch("down"))
    with pytest.raises(ActionDeferredError, match="实时输入"):
        session.touch("up", 0.2, 0.3)
    with pytest.raises(ActionDeferredError):
        session.tap(0.5, 0.5)
    assert session._manual_touch
    session.realtime_input(OWNER, {"type": "release"})
    assert legacy == ["down", "up"]


def test_transport_failure_releases_other_holds_and_retains_failed_key(session: Any) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, key("down"))
    session.controller.fail = True
    with pytest.raises(ConnectionError, match="disconnected"):
        session.realtime_input(OWNER, {"type": "scroll", "x": 0.5, "y": 0.5, "hscroll": 0, "vscroll": 1})
    assert session._realtime_keys == {(OTHER, 29): 0}
    assert not session._realtime_touches
    assert session._manual_touch
    session.controller.fail = False
    session.release_realtime()
    assert not session._manual_touch
    session.realtime_input(OWNER, touch("down"))
    assert session._manual_touch


def test_failed_down_and_up_release_uncertain_key(session: Any) -> None:
    session.controller.fail = True
    with pytest.raises(ConnectionError):
        session.realtime_input(OWNER, key("down"))
    assert session.controller.calls == [("key", "down", 29, 0, 0), ("key", "up", 29, 0, 0)]
    assert session._realtime_keys == {(OWNER, 29): 0}
    assert session._manual_touch
    session.controller.fail = False
    session.release_realtime()
    assert not session._manual_touch
    session.realtime_input(OWNER, key("down"))
    session.controller.fail = True
    with pytest.raises(ConnectionError):
        session.realtime_input(OWNER, key("up"))
    assert session.controller.calls[-2:] == [("key", "up", 29, 0, 0)] * 2
    assert session._realtime_keys == {(OWNER, 29): 0}
    assert session._manual_touch
    session.controller.fail = False
    session.release_realtime()
    assert not session._manual_touch


def test_capability_loss_resets_state_without_success(session: Any) -> None:
    session.realtime_input(OWNER, key("down"))
    session.controller.channel = "adb"
    with pytest.raises(RuntimeError, match="fallback"):
        session.realtime_input(OWNER, {"type": "release"})
    assert not session._manual_touch
    assert session.controller.calls[-1][1] == "up"


def test_shutdown_releases_before_transport_close(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, key("down"))
    original_close = session.controller.close

    def close() -> None:
        assert not session._realtime_touches
        assert not session._realtime_keys
        assert not session._manual_touch
        original_close()

    monkeypatch.setattr(session.controller, "close", close)
    session.stop()
    assert session.controller.calls[-1] == ("key", "up", 29, 0, 0)
    with pytest.raises(RuntimeError, match="关闭"):
        session.realtime_input(OWNER, {"type": "text", "text": "late"})


@pytest.fixture()
def rpc(session: Any, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> RpcServer:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    monkeypatch.delenv("GAMEPILOT_PROJECT_DIR", raising=False)
    server = RpcServer(io.StringIO(), io.StringIO())
    server.sessions.sessions[session.device_id] = session
    return server


def invoke(rpc: RpcServer, params: dict[str, Any]) -> dict[str, Any]:
    rpc.handle_line(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "device.input", "params": params}))
    stream = rpc._stdout
    assert isinstance(stream, io.StringIO)
    response: dict[str, Any] = json.loads(stream.getvalue().splitlines()[-1])
    return response


def test_failed_device_release_retries_only_remaining_holds(
    rpc: RpcServer, session: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    session.realtime_input(OWNER, touch("down", 0))
    session.realtime_input(OWNER, touch("down", 1))
    session.realtime_input(OWNER, key("down", 29, metastate=1))
    session.realtime_input(OTHER, key("down", 29))  # shared physical key
    session.realtime_input(OTHER, key("down", 30))
    original_up = session.controller.touch_up
    attempts: list[int] = []
    failing = True

    def up(*, pointer_id: int, owner: str) -> None:
        attempts.append(pointer_id)
        if failing and pointer_id == 1:
            raise ConnectionError("temporary UP failure")
        original_up(pointer_id=pointer_id, owner=owner)

    monkeypatch.setattr(session.controller, "touch_up", up)
    session.controller.fail = True
    request = json.dumps(
        {"jsonrpc": "2.0", "id": 9, "method": "device.release", "params": {"deviceId": session.device_id}}
    )
    rpc.handle_line(request)
    assert "error" in json.loads(rpc._stdout.getvalue().splitlines()[-1])
    assert attempts == [1, 2]  # continue after the first failed UP
    assert session._realtime_touches == {(OWNER, 0): 1}
    assert sorted(code for _, code in session._realtime_keys) == [29, 30]
    assert session._manual_touch
    with pytest.raises(ActionDeferredError), session._automatic_input():
        pytest.fail("uncertain holds must keep automatic input gated")

    failing = False
    session.controller.fail = False
    rpc.handle_line(request)
    assert json.loads(rpc._stdout.getvalue().splitlines()[-1])["result"] == {"ok": True}
    assert attempts == [1, 2, 1]
    assert not session._realtime_touches
    assert not session._realtime_keys
    assert not session._manual_touch
    calls = len(session.controller.calls)
    rpc.handle_line(request)
    assert len(session.controller.calls) == calls  # successful release is idempotent
    assert attempts == [1, 2, 1]


def test_failed_legacy_release_remains_retryable(session: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[str] = []
    failing = True

    def legacy(phase: str, *_: Any) -> None:
        calls.append(phase)
        if phase == "up" and failing:
            raise ConnectionError("temporary legacy UP failure")

    monkeypatch.setattr(session.controller, "touch", legacy, raising=False)
    session.touch("down", 0.2, 0.3)
    with pytest.raises(ConnectionError):
        session.release_realtime()
    assert session._legacy_manual_touch
    assert session._manual_touch
    failing = False
    session.release_realtime()
    assert calls == ["down", "up", "up"]
    assert not session._legacy_manual_touch
    assert not session._manual_touch


def test_device_release_releases_all_owners(rpc: RpcServer, android_session: Any) -> None:
    session, channel, _control = android_session
    session.realtime_input(OWNER, touch("down", 0))
    session.realtime_input(OTHER, touch("down", 1))
    assert channel._active_touches
    rpc.handle_line(
        json.dumps(
            {"jsonrpc": "2.0", "id": 9, "method": "device.release", "params": {"deviceId": session.device_id}}
        )
    )
    response = json.loads(rpc._stdout.getvalue().splitlines()[-1])
    assert response == {"jsonrpc": "2.0", "id": 9, "result": {"ok": True}}
    assert not session._realtime_touches
    assert not channel._active_touches


def test_android_rpc_touch_lifecycle_serializes_physical_slots(rpc: RpcServer, android_session: Any) -> None:
    session, channel, control = android_session

    def send(owner: str, event: dict[str, Any]) -> None:
        response = invoke(rpc, {"deviceId": session.device_id, "owner": owner, "event": event})
        assert response == {"jsonrpc": "2.0", "id": 1, "result": {"ok": True}}

    send(OWNER, touch("down", 0))
    send(OTHER, touch("down", 0))
    assert session._realtime_touches == {(OWNER, 0): 1, (OTHER, 0): 2}
    assert channel._active_touches == {1: (OWNER, 0.2, 0.3), 2: (OTHER, 0.2, 0.3)}
    send(OWNER, {**touch("move"), "x": 0.4, "y": 0.5})
    send(OWNER, {**touch("up"), "x": 0.8, "y": 0.9})
    send(OTHER, {"type": "release"})
    send(OWNER, touch("down", 9))  # local identity is not the physical slot
    send(OWNER, {"type": "release"})
    decoded = [struct.unpack(">BBQIIHHHII", packet) for packet in control.packets]
    assert [(packet[1], packet[2], packet[3], packet[4]) for packet in decoded] == [
        (0, 17, 20, 60),
        (0, 18, 20, 60),
        (2, 17, 40, 100),
        (2, 17, 80, 180),
        (1, 17, 80, 180),
        (1, 18, 20, 60),
        (0, 17, 20, 60),
        (1, 17, 20, 60),
    ]
    assert not session._manual_touch
    assert not channel._active_touches


def test_android_all_ten_local_pointers_remain_integer_slots(android_session: Any) -> None:
    session, channel, control = android_session
    for pointer in range(10):
        session.realtime_input(OWNER, touch("down", pointer))
    assert session._realtime_touches == {(OWNER, pointer): pointer + 1 for pointer in range(10)}
    assert all(type(slot) is int for slot in session._realtime_touches.values())
    with pytest.raises(ValueError, match="上限"):
        session.realtime_input(OTHER, touch("down"))
    session.realtime_input(OWNER, {"type": "release"})
    assert [struct.unpack(">BBQIIHHHII", p)[2] for p in control.packets[:10]] == list(range(17, 27))
    assert not channel._active_touches


def test_android_scheduled_contact_is_released_before_realtime_slot_reuse(android_session: Any) -> None:
    from gamepilot.core.touch_scheduler import get_touch_scheduler

    session, channel, control = android_session
    session.engine.start()
    scheduler = get_touch_scheduler(session.controller)
    assert scheduler is not None
    handle = scheduler.submit(session.engine._touch_owner, 1, [(0, "down", 0.1, 0.1)])
    assert handle.done.wait(2)
    assert handle.error is None
    session.realtime_input(OWNER, touch("down"))
    assert session.engine.paused
    assert channel._active_touches == {1: (OWNER, 0.2, 0.3)}
    assert [(p[1], p[2]) for p in map(lambda packet: struct.unpack(">BBQIIHHHII", packet), control.packets)] == [
        (0, 17),
        (1, 17),
        (0, 17),
    ]


@pytest.mark.parametrize("pointer", [True, False, (1, 0.2, 0.3), 0, 11, 1.0, "1", None])
@pytest.mark.parametrize("method", ["touch_down", "touch_move", "touch_up"])
def test_android_physical_pointer_validation_cannot_be_bypassed(
    android_session: Any, pointer: Any, method: str
) -> None:
    session, _channel, control = android_session
    args = () if method == "touch_up" else (0.2, 0.3)
    with pytest.raises(ValueError, match="pointer_id"):
        getattr(session.controller, method)(*args, pointer_id=pointer, owner=OWNER)
    assert not control.packets
    assert session.controller._scrcpy is not None


@pytest.mark.parametrize("pointer", [True, False, [1, 0.2, 0.3], -1, 10, 1.0, "1", None])
def test_android_rpc_rejects_invalid_local_identity_before_state_changes(
    rpc: RpcServer, android_session: Any, pointer: Any
) -> None:
    session, channel, control = android_session
    session.realtime_input(OWNER, touch("down"))
    packets_before = list(control.packets)
    response = invoke(rpc, {"deviceId": session.device_id, "owner": OTHER, "event": touch("down", pointer)})
    assert "error" in response
    assert control.packets == packets_before
    assert session._realtime_touches == {(OWNER, 0): 1}
    assert channel._active_touches == {1: (OWNER, 0.2, 0.3)}
    assert session._manual_touch


def test_android_shutdown_sends_up_before_socket_close(android_session: Any) -> None:
    session, channel, control = android_session
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, key("down"))
    session.stop()
    events = [(packet[0], packet[1]) for packet in control.packets]
    assert events[:2] == [(2, 0), (0, 0)]
    # Owners are stored in a set; cleanup order across owners is intentionally unspecified.
    assert sorted(events[2:]) == [(0, 1), (2, 1)]
    assert control.closed
    assert not channel._active_touches
    assert not session._realtime_touches
    assert not session._realtime_keys
    assert not session._manual_touch


def test_android_transport_error_retains_uncertain_holds_and_never_falls_back(android_session: Any) -> None:
    session, channel, control = android_session
    session.realtime_input(OWNER, touch("down"))
    session.realtime_input(OTHER, key("down"))
    control.fail = True
    with pytest.raises(RuntimeError, match="控制通道断开"):
        session.realtime_input(OWNER, touch("move"))
    assert session.controller._scrcpy is None
    assert control.closed
    assert not channel._active_touches
    # Closing the lower-level channel is not confirmation that Android received UP.
    assert session._realtime_touches == {(OWNER, 0): 1}
    assert session._realtime_keys == {(OTHER, 29): 0}
    assert session._manual_touch
    with pytest.raises(RuntimeError, match="控制通道"):
        session.release_realtime()
    assert session._manual_touch


def test_rpc_registered_and_forwards(rpc: RpcServer, session: Any) -> None:
    assert invoke(rpc, {"deviceId": session.device_id, "owner": OWNER, "event": touch("down")})["result"] == {
        "ok": True
    }
    assert session._manual_touch
    assert invoke(rpc, {"deviceId": session.device_id, "owner": OWNER, "event": {"type": "release"}})["result"] == {
        "ok": True
    }
    assert not session._manual_touch


@pytest.mark.parametrize(
    "event",
    [
        None,
        [],
        {},
        {"type": "unknown"},
        {"type": []},
        {"type": "release", "owner": "forged"},
        {"type": "text", "text": 1},
        {**touch("down"), "x": True},
        {**touch("down"), "y": "0.5"},
        {**touch("down"), "x": float("nan")},
        {**touch("down"), "x": float("inf")},
        {**touch("down"), "x": -0.1},
        {**touch("down"), "y": 1.1},
        {**touch("down"), "x": 10**400},
        touch("cancel"),
        touch("down", True),
        touch("down", -1),
        touch("down", 10),
        key("move"),
        key("down", True),
        key("down", -1),
        key("down", repeat=-1),
        key("down", metastate=1.2),
        key("down", repeat=True),
        {"type": "scroll", "x": 0, "y": 0, "hscroll": float("nan"), "vscroll": 0},
        {"type": "scroll", "x": 0, "y": 0, "hscroll": 0, "vscroll": 0, "buttons": -1},
    ],
)
def test_rpc_rejects_invalid_events_without_mutation(rpc: RpcServer, session: Any, event: object) -> None:
    response = invoke(rpc, {"deviceId": session.device_id, "owner": OWNER, "event": event})
    assert "error" in response
    assert not session._manual_touch
    assert not session.controller.calls
    assert not session.controller.pointer_events


@pytest.mark.parametrize(
    "owner", [None, True, "", " ", "scheduler:flow", "manual:x", "manual:00000000-0000-4000-8000-00000000000A"]
)
def test_rpc_rejects_non_runtime_owner(rpc: RpcServer, session: Any, owner: object) -> None:
    assert "error" in invoke(rpc, {"deviceId": session.device_id, "owner": owner, "event": touch("down")})
    assert not session._manual_touch


@pytest.mark.parametrize("device", [None, True, "", " ", " android:fake", "android:missing"])
def test_rpc_rejects_invalid_or_disconnected_device(rpc: RpcServer, device: object) -> None:
    assert "error" in invoke(rpc, {"deviceId": device, "owner": OWNER, "event": {"type": "release"}})


def test_rpc_rejects_unknown_envelope_fields(rpc: RpcServer, session: Any) -> None:
    assert "error" in invoke(
        rpc, {"deviceId": session.device_id, "owner": OWNER, "event": {"type": "release"}, "extra": 1}
    )


def test_rpc_platform_and_transport_failure_are_not_success(rpc: RpcServer, session: Any) -> None:
    session.controller.scheme = "Windows"
    response = invoke(rpc, {"deviceId": session.device_id, "owner": OWNER, "event": {"type": "text", "text": "hello"}})
    assert "Android" in response["error"]["message"]
    session.controller.scheme = "Android"
    session.controller.fail = True
    response = invoke(rpc, {"deviceId": session.device_id, "owner": OWNER, "event": key("down")})
    assert "disconnected" in response["error"]["message"]
    assert "result" not in response
