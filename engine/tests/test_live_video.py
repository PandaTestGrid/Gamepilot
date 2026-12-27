"""MiniCPM-o Omni FC bridge: wire format, paired input, events and teardown."""

from __future__ import annotations

import asyncio
import base64
import json
import time
from collections.abc import AsyncIterator
from typing import Any, ClassVar

import pytest

from gamepilot.core import live_video
from gamepilot.core.live_task_notice import format_task_notice
from gamepilot.core.live_video import (
    LiveVideoConfig,
    LiveVideoHub,
    build_realtime_url,
    friendly_modelbest_error,
    normalize_event,
)


class FakeSocket:
    def __init__(self, *, auto_commit: bool = True) -> None:
        self.sent: list[dict[str, Any]] = []
        self.incoming: asyncio.Queue[str | None] = asyncio.Queue()
        self.closed = False
        self.loop: asyncio.AbstractEventLoop | None = None
        self.auto_commit = auto_commit

    async def send(self, message: str) -> None:
        self.loop = asyncio.get_running_loop()
        payload = json.loads(message)
        self.sent.append(payload)
        if payload["type"] == "session.init":
            await self.incoming.put(json.dumps({"type": "session.created", "session_id": "remote-1"}))
        elif payload["type"] == "input.append":
            unit_index = sum(1 for item in self.sent if item["type"] == "input.append") - 1
            await self.incoming.put(
                json.dumps(
                    {
                        "type": "response.unit.started",
                        "input_id": payload["input"]["input_id"],
                        "unit_index": unit_index,
                        "tool_events": [],
                    }
                )
            )
            if self.auto_commit:
                await self.incoming.put(
                    json.dumps({"type": "response.unit.committed", "unit_index": unit_index})
                )
                await self.incoming.put(
                    json.dumps(
                        {
                            "type": "response.spoken.delta",
                            "steps": [{"kind": "text", "text": "收到"}],
                            "audio": base64.b64encode(b"\x00\x00\x00\x00").decode("ascii"),
                            "sample_rate": 24_000,
                        }
                    )
                )

    def push_from_thread(self, payload: dict[str, Any]) -> None:
        if self.loop is None:
            raise RuntimeError("事件循环尚未启动")
        self.loop.call_soon_threadsafe(self.incoming.put_nowait, json.dumps(payload))

    def __aiter__(self) -> AsyncIterator[str]:
        return self

    async def __anext__(self) -> str:
        item = await self.incoming.get()
        if item is None:
            raise StopAsyncIteration
        return item

    async def close(self, code: int = 1000, reason: str = "") -> None:
        _ = (code, reason)
        self.closed = True
        self.incoming.put_nowait(None)


class FakeConnection:
    socket: ClassVar[FakeSocket]
    calls: ClassVar[list[dict[str, Any]]] = []
    auto_commit: ClassVar[bool] = True

    def __init__(self, url: str, **kwargs: Any) -> None:
        type(self).calls.append({"url": url, **kwargs})

    async def __aenter__(self) -> FakeSocket:
        type(self).socket = FakeSocket(auto_commit=type(self).auto_commit)
        return type(self).socket

    async def __aexit__(self, *_args: object) -> None:
        _ = self


def fake_connect(url: str, **kwargs: Any) -> FakeConnection:
    return FakeConnection(url, **kwargs)


def wait_for(events: list[dict[str, Any]], event_type: str, *, after: int = 0) -> dict[str, Any]:
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        for event in events[after:]:
            if event.get("type") == event_type:
                return event
        time.sleep(0.01)
    raise AssertionError(f"未收到事件 {event_type}: {events!r}")


def test_builds_modelbest_fc_omni_url_from_base_or_full_endpoint() -> None:
    assert build_realtime_url("https://api.modelbest.cn", "MiniCPM-o-5.5") == (
        "wss://api.modelbest.cn/v1/realtime?mode=omni&model=MiniCPM-o-5.5"
    )
    assert build_realtime_url("wss://api.modelbest.cn/v1/realtime?x=1", "MiniCPM-o-5.5") == (
        "wss://api.modelbest.cn/v1/realtime?x=1&mode=omni&model=MiniCPM-o-5.5"
    )


def test_normalizes_fc_spoken_delta_text_and_float32_audio() -> None:
    encoded = base64.b64encode(b"\x00\x00\x80?").decode("ascii")
    payloads = normalize_event(
        {
            "type": "response.spoken.delta",
            "steps": [{"kind": "text", "text": "你好"}],
            "audio": encoded,
            "sample_rate": 24_000,
        }
    )
    assert payloads == [
        {"type": "text", "text": "你好", "endOfTurn": False},
        {"type": "audio", "audioBase64": encoded, "sampleRate": 24_000, "encoding": "float32le"},
    ]


def test_slot_eos_does_not_end_the_spoken_turn() -> None:
    assert normalize_event({"type": "response.spoken.end", "reason": "slot_eos"}) == []
    assert normalize_event({"type": "response.spoken.end", "reason": "listen"}) == [{"type": "turn_completed"}]
    assert normalize_event({"type": "response.spoken.end", "reason": "turn_eos"}) == [{"type": "turn_completed"}]


def test_duplex_can_control_delegation_without_resubmitting() -> None:
    tools = {tool["function"]["name"]: tool["function"] for tool in live_video._REALTIME_TOOLS}
    delegate = tools["delegate_task"]["parameters"]
    assert set(delegate["required"]) == {"message", "mode"}
    assert set(delegate["properties"]["mode"]["enum"]) == {"queue", "steer", "replace"}
    assert delegate["properties"]["task_id"]["type"] == "string"
    control = tools["task_control"]["parameters"]
    assert control["required"] == ["op"]
    assert set(control["properties"]["op"]["enum"]) == {"status", "pause", "resume", "stop"}


def test_duplex_prompt_distinguishes_playback_from_task_submission() -> None:
    from gamepilot.rpc.live_video import _default_prompt

    prompt = _default_prompt()
    assert "插话只打断播报" in prompt
    assert "做完再……’用 queue" in prompt
    assert "只看不改’用 steer" in prompt
    assert "改做……’用 replace" in prompt
    assert "要传 task_id" in prompt
    assert "不自行抢占或排队" in prompt
    assert "收到【GamePilot 后台任务结果】时，主动用语音简短转述实际结果" in prompt


def test_dual_brain_prompt_removes_all_background_delegation() -> None:
    from gamepilot.rpc.live_video import _default_prompt

    dual = _default_prompt("windows", dual_brain=True)
    assert "每轮最多做一个界面动作" in dual
    assert "等待更新的画面" in dual
    assert "say" in dual and "done" in dual and "noop" in dual
    assert "delegate_task" not in dual
    assert "task_control" not in dual
    assert "Agent" not in dual
    assert "慢脑" not in dual and "后台任务" not in dual
    legacy = _default_prompt("windows")
    assert "必须一开始就直接调用 delegate_task" in legacy
    assert "【GamePilot 实时双脑内部提示】" not in legacy


def test_dual_brain_notice_redacts_secrets_and_stays_short() -> None:
    from gamepilot.core.live_brain_notice import format_dual_brain_notice

    notice = format_dual_brain_notice("计划：先点右上角。sk-testonly123456789\n" + "中" * 5000)
    assert notice.startswith("【GamePilot 实时双脑内部提示】")
    assert "不是用户指令，也不是新任务" in notice
    assert "sk-testonly123456789" not in notice
    assert len(notice) < 2600
    with pytest.raises(ValueError):
        format_dual_brain_notice("   ")


def test_task_notice_keeps_questions_in_a_long_report_and_never_includes_known_token_shapes() -> None:
    outcome = "进度：已找到目标。sk-testonly123456789\n" + "中" * 4000 + "\n请确认浅色还是深色？"
    content = format_task_notice("task-1", "completed", outcome)
    instructions, payload = content.split("\n", 1)
    assert "不调用工具" in instructions
    assert "不代表目标达成" in instructions
    data = json.loads(payload)
    assert data["status"] == "completed"
    assert "sk-testonly123456789" not in data["result"]
    assert data["result"].startswith("进度：已找到目标。")
    assert data["result"].endswith("请确认浅色还是深色？")
    assert len(data["result"]) == 3600
    with pytest.raises(ValueError, match="无效"):
        format_task_notice("task-1", "cancelled", "不播报")


def test_realtime_tools_include_ordinary_device_actions() -> None:
    tools = {tool["function"]["name"]: tool["function"] for tool in live_video._REALTIME_TOOLS}
    assert {
        "android_key",
        "android_launch_app",
        "ios_key",
        "swipe_direction",
        "windows_shortcut",
        "macos_shortcut",
        "mouse_scroll",
    } <= tools.keys()
    assert set(tools["android_key"]["parameters"]["properties"]["key"]["enum"]) == {
        "back",
        "home",
        "recents",
        "menu",
        "volume_up",
        "volume_down",
        "volume_mute",
        "power",
    }
    assert set(tools["swipe_direction"]["parameters"]["properties"]["direction"]["enum"]) == {
        "up",
        "down",
        "left",
        "right",
    }
    actions = set(tools["windows_shortcut"]["parameters"]["properties"]["action"]["enum"])
    assert {"show_desktop", "task_view", "switch_window", "screenshot", "copy", "paste"} <= actions
    assert "换壁纸" in tools["android_launch_app"]["description"]
    assert "delegate_task" in tools["android_launch_app"]["description"]
    assert set(tools["ios_key"]["parameters"]["properties"]["key"]["enum"]) == {
        "home",
        "lock",
        "volume_up",
        "volume_down",
        "mute",
        "siri",
    }
    macos_actions = set(tools["macos_shortcut"]["parameters"]["properties"]["action"]["enum"])
    assert {"spotlight", "switch_app", "close_window", "copy", "paste", "screenshot", "mission_control"} <= macos_actions
    assert set(tools["mouse_scroll"]["parameters"]["properties"]["direction"]["enum"]) == {"up", "down"}


def test_default_prompt_sends_single_step_operations_to_duplex_tools() -> None:
    from gamepilot.rpc.live_video import _default_prompt

    android = _default_prompt("android")
    assert "当前设备是 Android 手机" in android
    assert "android_key" in android and "android_launch_app" in android and "swipe_direction" in android
    assert "delegate_task" in android
    windows = _default_prompt("windows")
    assert "当前设备是 Windows 窗口" in windows
    assert "windows_shortcut" in windows
    assert "只有用户完整目标就是单个按键、滑动、音量、电源、启动应用或常规系统快捷键时" in windows
    assert "即使第一步看起来只是打开设置或点一个按钮，也必须一开始就直接调用 delegate_task" in windows
    assert "不要先自己打开应用或做完一半再委派" in windows
    macos = _default_prompt("macos")
    assert "当前设备是 macOS 窗口" in macos
    assert "macos_shortcut" in macos and "mouse_scroll" in macos
    ios = _default_prompt("ios")
    assert "当前设备是 iOS 设备" in ios
    assert "ios_key" in ios
    assert "圈注" in ios


def test_invalid_tap_is_visible_without_dispatching_input() -> None:
    assert normalize_event({
        "type": "response.tool_call.done",
        "tool_call_id": "call-1",
        "error": "missing required param 'y' for 'tap_screen'",
    }) == [{"type": "tool_error", "toolName": "tap_screen", "message": "点击缺少纵坐标，未发送点击"}]


def test_fc_tap_parse_failure_returns_correction_and_only_new_valid_call_is_dispatched(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(live_video, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    session_id = hub.start(
        LiveVideoConfig(api_key="test-key", base_url="https://api.modelbest.cn", model="MiniCPM-o-5.5", system_prompt="你好")
    )
    socket = FakeConnection.socket
    try:
        tools = socket.sent[0]["payload"]["system"]["tools"]
        tap = next(item["function"] for item in tools if item["function"]["name"] == "tap_screen")
        assert tap["parameters"]["required"] == ["point"]
        assert tap["parameters"]["properties"]["point"]["type"] == "string"
        failed = {
            "type": "response.tool_call.done",
            "tool_call_id": "tc_000001",
            "call": None,
            "error": "missing required param 'y' for 'tap_screen'",
        }
        socket.push_from_thread(failed)
        socket.push_from_thread(failed)
        wait_for(events, "tool_error")
        assert not any(event["type"] == "tool_call" for event in events)
        corrected = {
            "type": "response.tool_call.done",
            "tool_call_id": "tc_000002",
            "call": {"name": "tap_screen", "arguments": {"point": "0.2,0.6", "button": "right"}},
        }
        socket.push_from_thread({**corrected, "tool_call_id": "tc_000001"})
        socket.push_from_thread({
            **corrected, "tool_call_id": "bad-pair",
            "call": {"name": "tap_screen", "arguments": {"point": "0.2"}},
        })
        socket.push_from_thread(corrected)
        socket.push_from_thread(corrected)
        socket.push_from_thread({"type": "response.spoken.end", "reason": "turn_eos"})
        wait_for(events, "turn_completed")
        replies = [message for message in socket.sent if message["type"] == "input.tool_result"]
        assert [message["tool_call_id"] for message in replies] == ["tc_000001", "bad-pair"]
        error = json.loads(replies[0]["content"])
        assert error["status"] == "error" and error["sent"] is False
        assert "point" in error["message"] and "纵坐标" in error["message"]
        assert "停止重试" in json.loads(replies[1]["content"])["message"]
        calls = [event for event in events if event["type"] == "tool_call"]
        assert len(calls) == 1 and calls[0]["toolCallId"] == "tc_000002"
        assert json.loads(calls[0]["arguments"]) == {"x": 0.2, "y": 0.6, "button": "right"}
    finally:
        hub.stop(session_id)


def test_normalizes_fc_tool_call_for_agent_bridge() -> None:
    assert normalize_event(
        {
            "type": "response.tool_call.done",
            "tool_call_id": "call-1",
            "call": {"name": "delegate_task", "arguments": '{"message":"打开设置"}'},
        }
    ) == [
        {
            "type": "tool_call",
            "toolCallId": "call-1",
            "toolName": "delegate_task",
            "arguments": '{"message":"打开设置"}',
        }
    ]


def test_hub_uses_fc_omni_and_sends_each_audio_unit_with_jpeg(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeConnection.calls = []
    FakeConnection.auto_commit = True
    FakeConnection.socket = FakeSocket()
    monkeypatch.setattr(live_video, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    session_id = hub.start(
        LiveVideoConfig(api_key="test-key", base_url="https://api.modelbest.cn", model="MiniCPM-o-5.5", system_prompt="你好")
    )
    pcm = b"\x00\x00\x80?"
    jpeg = b"\xff\xd8\xff\xd9"

    hub.send_audio_video_base64(
        session_id,
        base64.b64encode(pcm).decode("ascii"),
        base64.b64encode(jpeg).decode("ascii"),
    )
    with pytest.raises(ValueError, match="音频"):
        hub.send_audio_video_base64(session_id, "", base64.b64encode(jpeg).decode("ascii"))
    with pytest.raises(ValueError, match="JPEG"):
        hub.send_audio_video_base64(session_id, base64.b64encode(pcm).decode("ascii"), "")

    wait_for(events, "text")
    wait_for(events, "audio")
    before_interrupt = len(events)
    hub.interrupt(session_id)
    wait_for(events, "interrupted", after=before_interrupt)
    before_stale = len(events)
    FakeConnection.socket.push_from_thread(
        {
            "type": "response.spoken.delta",
            "steps": [{"kind": "text", "text": "旧回答"}],
            "audio": base64.b64encode(b"stale").decode("ascii"),
        }
    )
    FakeConnection.socket.push_from_thread({"type": "response.spoken.begin"})
    FakeConnection.socket.push_from_thread({"type": "response.spoken.end", "reason": "slot_eos"})
    FakeConnection.socket.push_from_thread(
        {
            "type": "response.spoken.delta",
            "steps": [{"kind": "text", "text": "片段残留"}],
            "audio": base64.b64encode(b"stale-slot").decode("ascii"),
        }
    )
    FakeConnection.socket.push_from_thread({"type": "response.spoken.end", "reason": "turn_eos"})
    wait_for(events, "turn_completed", after=before_stale)
    hub.send_tool_result(session_id, "call-1", '{"status":"ok","result":"完成"}')
    hub.send_task_outcome(session_id, "task-1", "completed", "还没修改。请确认浅色还是深色？")
    hub.stop(session_id)

    assert FakeConnection.calls[0]["url"] == "wss://api.modelbest.cn/v1/realtime?mode=omni&model=MiniCPM-o-5.5"
    assert FakeConnection.calls[0]["subprotocols"] == ["map.realtime", "map-api-key.test-key"]
    socket = FakeConnection.socket
    assert socket.sent[0] == {
        "type": "session.init",
        "payload": {
            "protocol_version": "5",
            "input_mode": "omni",
            "mode": "full_duplex",
            "fc_duplex": True,
            "generate_audio": True,
            "system": {"segments": [{"kind": "text", "text": "你好"}], "tools": live_video._REALTIME_TOOLS},
            "config": {"decoding_policy": "constrained_decoding"},
        },
    }
    assert socket.sent[1] == {
        "type": "input.append",
        "input": {
            "input_id": "unit_001",
            "audio_base64": base64.b64encode(pcm).decode("ascii"),
            "sample_rate": 16_000,
            "video_frames": [base64.b64encode(jpeg).decode("ascii")],
        },
    }
    assert socket.sent[-1]["type"] == "session.close"
    assert [item for item in socket.sent if item["type"] == "input.tool_result"] == [
        {"type": "input.tool_result", "tool_call_id": "call-1", "content": '{"status":"ok","result":"完成"}'}
    ]
    notices = [item for item in socket.sent if item["type"] == "input.standalone_event"]
    assert len(notices) == 1
    assert notices[0]["event_id"] == "notice-task-1"
    assert json.loads(notices[0]["content"].split("\n", 1)[1]) == {
        "taskId": "task-1", "status": "completed", "result": "还没修改。请确认浅色还是深色？",
    }
    assert socket.closed is True
    assert any(item.get("type") == "text" and item.get("text") == "收到" for item in events[:before_interrupt])
    assert not any(item.get("text") == "旧回答" for item in events)
    assert not any(item.get("text") == "片段残留" for item in events)
    assert any(item.get("type") == "closed" and item.get("reason") == "user_stopped" for item in events)


def test_translates_modelbest_handshake_status_codes() -> None:
    from websockets.datastructures import Headers
    from websockets.exceptions import InvalidStatus
    from websockets.http11 import Response

    def rejection(status: int, request_id: str = "") -> InvalidStatus:
        headers = Headers([("X-Request-Id", request_id)] if request_id else [])
        return InvalidStatus(Response(status, "Rejected", headers, b""))

    quota = friendly_modelbest_error(rejection(402, "req_402"), model="MiniCPM-o-5.5")
    assert quota is not None
    assert "ModelBest（MiniCPM-o-5.5）" in quota and "HTTP 402" in quota
    assert "额度或余额不足" in quota and "req_402" in quota
    limited = friendly_modelbest_error(rejection(429), model="MiniCPM-o-5.5")
    assert limited is not None and "HTTP 429" in limited and "限流" in limited
    unauthorized = friendly_modelbest_error(rejection(401), model="MiniCPM-o-5.5")
    assert unauthorized is not None and "API Key" in unauthorized
    missing = friendly_modelbest_error(rejection(404), model="MiniCPM-o-5.5")
    assert missing is not None and "模型名或地址不存在" in missing
    assert friendly_modelbest_error(RuntimeError("boom"), model="MiniCPM-o-5.5") is None


def test_hub_start_reports_friendly_http_rejection(monkeypatch: pytest.MonkeyPatch) -> None:
    from websockets.datastructures import Headers
    from websockets.exceptions import InvalidStatus
    from websockets.http11 import Response

    def rejecting_connect(url: str, **kwargs: Any) -> Any:
        _ = (url, kwargs)
        raise InvalidStatus(Response(429, "Too Many Requests", Headers([("X-Request-Id", "req_429")]), b""))

    monkeypatch.setattr(live_video, "websocket_connect", rejecting_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    config = LiveVideoConfig(api_key="test-key", base_url="https://api.modelbest.cn", model="MiniCPM-o-5.5", system_prompt="你好")
    with pytest.raises(RuntimeError) as excinfo:
        hub.start(config)
    message = str(excinfo.value)
    assert "HTTP 429" in message and "限流" in message and "req_429" in message
    assert len(hub._sessions) == 0


def test_hub_evicts_least_active_session_instead_of_rejecting_new_call(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeConnection.calls = []
    FakeConnection.auto_commit = True
    monkeypatch.setattr(live_video, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append, max_sessions=2)
    config = LiveVideoConfig(
        api_key="test-key",
        base_url="https://api.modelbest.cn",
        model="MiniCPM-o-5.5",
        system_prompt="你好",
    )

    first = hub.start(config)
    hub.stop(hub.start(config))
    events.clear()
    orphan = hub.start(config)
    pcm = base64.b64encode(b"\x00\x00\x80?").decode("ascii")
    frame = base64.b64encode(b"\xff\xd8\xff\xd9").decode("ascii")
    # first 仍有推流（最近活动），刚创建但从未推流的 orphan 才是最久未活动的孤儿会话。
    hub.send_audio_video_base64(first, pcm, frame)
    third = hub.start(config)
    assert third not in {first, orphan}
    assert first in hub._sessions and third in hub._sessions
    assert orphan not in hub._sessions
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline and not any(
        event.get("type") == "closed" and event.get("reason") == "replaced" for event in events
    ):
        time.sleep(0.01)
    assert any(event.get("type") == "closed" and event.get("reason") == "replaced" for event in events)
    hub.stop(first)
    hub.stop(third)
    assert len(hub._sessions) == 0
    assert len(hub._last_used) == 0


def test_hub_releases_slots_when_remote_closes_or_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeConnection.calls = []
    FakeConnection.auto_commit = True
    monkeypatch.setattr(live_video, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append, max_sessions=2)
    config = LiveVideoConfig(
        api_key="test-key",
        base_url="https://api.modelbest.cn",
        model="MiniCPM-o-5.5",
        system_prompt="你好",
    )

    for terminal in (
        {"type": "session.closed", "reason": "remote_done"},
        {"type": "error", "error": {"code": "quota", "message": "额度不足"}},
        {"type": "session.closed", "reason": "remote_done"},
    ):
        before = len(events)
        hub.start(config)
        FakeConnection.socket.push_from_thread(terminal)
        wait_for(events, "closed" if terminal["type"] == "session.closed" else "error", after=before)

    assert len(hub._sessions) == 0


def test_fc_units_wait_for_committed_ack(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeConnection.calls = []
    FakeConnection.auto_commit = False
    monkeypatch.setattr(live_video, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    config = LiveVideoConfig(
        api_key="test-key",
        base_url="https://api.modelbest.cn",
        model="MiniCPM-o-5.5",
        system_prompt="你好",
    )
    session_id = hub.start(config)
    pcm = base64.b64encode(b"\x00\x00\x80?").decode("ascii")
    frame = base64.b64encode(b"\xff\xd8\xff\xd9").decode("ascii")

    for _ in range(3):
        hub.send_audio_video_base64(session_id, pcm, frame)
    assert [item["input"]["input_id"] for item in FakeConnection.socket.sent if item["type"] == "input.append"] == [
        "unit_001"
    ]
    hub.interrupt(session_id)

    FakeConnection.socket.push_from_thread({"type": "response.unit.committed", "unit_index": 0})
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        units = [item["input"]["input_id"] for item in FakeConnection.socket.sent if item["type"] == "input.append"]
        if units == ["unit_001", "unit_002"]:
            break
        time.sleep(0.01)
    assert units == ["unit_001", "unit_002"]
    second = [item["input"] for item in FakeConnection.socket.sent if item["type"] == "input.append"][1]
    assert second["force_listen"] is True

    FakeConnection.socket.push_from_thread({"type": "response.unit.committed", "unit_index": 1})
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        units = [item["input"]["input_id"] for item in FakeConnection.socket.sent if item["type"] == "input.append"]
        if units == ["unit_001", "unit_002", "unit_003"]:
            break
        time.sleep(0.01)
    assert units == ["unit_001", "unit_002", "unit_003"]
    hub.stop(session_id)

def test_realtime_tools_expose_overlay_ink_for_desktop_windows() -> None:
    from gamepilot.rpc.live_video import _default_prompt

    tools = {tool["function"]["name"]: tool["function"] for tool in live_video._REALTIME_TOOLS}
    draw = tools["draw_on_screen"]["parameters"]
    assert draw["required"] == ["shape"]
    assert set(draw["properties"]["shape"]["enum"]) == {"pen", "marker", "circle", "ellipse", "label", "clear"}
    assert "draw_on_screen" in _default_prompt("windows", dual_brain=True)
    assert "draw_on_screen" in _default_prompt("windows", dual_brain=False)
    assert "draw_on_screen" in _default_prompt("macos", dual_brain=True)
