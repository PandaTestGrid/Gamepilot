"""Direct realtime wire contract, without live credentials, sockets or physical devices."""

from __future__ import annotations

import asyncio
import base64
import json
import struct
from collections.abc import Callable
from typing import Any
from unittest.mock import Mock

import pytest

from gamepilot.core import google_live, live_video
from gamepilot.core.google_live import GoogleLiveSession, google_setup_message
from gamepilot.core.live_video import LiveVideoConfig, LiveVideoHub, LiveVideoSession
from gamepilot.rpc import live_video as adapter

JPEG = base64.b64encode(b"\xff\xd8\xff\xd9").decode()
AUDIO = base64.b64encode(struct.pack("<f", 0.25) * 2048).decode()


class Wire:
    """Single-service fake with no automatic tool response or audio ACK."""

    def __init__(self) -> None:
        self.messages: list[dict[str, Any]] = []
        self.inbox: asyncio.Queue[str | None] = asyncio.Queue()

    async def __aenter__(self) -> Wire:
        return self

    async def __aexit__(self, *_: object) -> None:
        pass

    def __aiter__(self) -> Wire:
        return self

    async def __anext__(self) -> str:
        value = await self.inbox.get()
        if value is None:
            raise StopAsyncIteration
        return value

    async def send(self, value: str) -> None:
        item = json.loads(value)
        self.messages.append(item)
        if "setup" in item:
            self.inbox.put_nowait('{"setupComplete":{}}')
        elif item.get("type") == "session.init":
            self.inbox.put_nowait('{"type":"session.created"}')

    async def close(self, **_kwargs: object) -> None:
        self.inbox.put_nowait(None)


def config(google: bool, direct: bool = True) -> LiveVideoConfig:
    return LiveVideoConfig(
        api_key="test-only",
        base_url="https://generativelanguage.googleapis.com" if google else "https://api.modelbest.cn",
        model="gemini-live-1" if google else "MiniCPM-o-5.5",
        system_prompt=adapter._default_prompt("ios", dual_brain=direct),
        dual_brain=direct,
    )


@pytest.mark.parametrize("google", [True, False])
def test_direct_turn_markers_do_not_change_legacy_tools(google: bool) -> None:
    def setup(direct: bool) -> str:
        cfg = config(google, direct)
        return json.dumps(google_setup_message(cfg), ensure_ascii=False) if google else live_video._session_init(cfg)

    before = setup(False)
    direct = setup(True)
    for name in ("say", "done", "noop"):
        assert f'"name": "{name}"' in direct
        assert f'"name": "{name}"' not in before
    assert "delegate_task" in before and "task_control" in before
    for forbidden in ("delegate_task", "task_control", "Agent", "慢脑"):
        assert forbidden not in direct
    assert before == setup(False)


def test_google_audio_and_visual_turns_are_independent(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(google_live, "websocket_connect", lambda *_args, **_kwargs: wire)
    hub = LiveVideoHub(lambda _event: None)
    sid = hub.start(config(True))
    try:
        hub.send_audio_video_base64(sid, AUDIO, "")
        assert len(wire.messages) == 2
        audio = wire.messages[-1]["realtimeInput"]
        assert set(audio) == {"audio"}
        assert len(base64.b64decode(audio["audio"]["data"])) == 4096
        hub.interrupt(sid)
        session = hub._get(sid)
        assert isinstance(session, GoogleLiveSession) and session._suppress_output.is_set()
        hub.send_instruction(sid, "打开设置", JPEG)
        assert not session._suppress_output.is_set()
        instruction = wire.messages[-1]["clientContent"]
        assert instruction["turnComplete"] is True
        assert instruction["turns"][0]["role"] == "user"
        parts = instruction["turns"][0]["parts"]
        assert parts[0] == {"inlineData": {"mimeType": "image/jpeg", "data": JPEG}}
        assert "打开设置" in parts[1]["text"]
        session._tool_names["tap-1"] = "tap_screen"
        hub.send_tool_result(sid, "tap-1", '{"status":"ok"}')
        ack = wire.messages[-1]["toolResponse"]["functionResponses"][0]
        assert ack["scheduling"] == "SILENT"
        assert ack["response"] == {"status": "ok"}
        hub.continue_turn(sid, JPEG, "第 1 步")
        followup = wire.messages[-1]["clientContent"]
        assert followup["turnComplete"] is True
        parts = followup["turns"][0]["parts"]
        assert parts[0]["inlineData"]["data"] == JPEG
        assert "第 1 步" in parts[1]["text"] and "用户新指令" not in parts[1]["text"]
        hub.send_instruction(sid, "不用了")
        assert len(wire.messages[-1]["clientContent"]["turns"][0]["parts"]) == 1
    finally:
        hub.stop(sid)


def test_modelbest_pairs_fresh_frame_with_next_queued_audio(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(live_video, "websocket_connect", lambda *_args, **_kwargs: wire)
    hub = LiveVideoHub(lambda _event: None)
    sid = hub.start(config(False))
    try:
        session = hub._get(sid)
        assert isinstance(session, LiveVideoSession)
        with pytest.raises(ValueError, match="JPEG"):
            hub.send_audio_video_base64(sid, AUDIO, "")
        hub.send_audio_video_base64(sid, AUDIO, JPEG)
        hub.send_audio_video_base64(sid, AUDIO, JPEG)
        hub.interrupt(sid)
        fresh = base64.b64encode(b"\xff\xd8fresh\xff\xd9").decode()
        hub.send_instruction(sid, "打开设置", fresh)
        assert wire.messages[-1]["type"] == "input.standalone_event"
        assert not session._suppress_output.is_set()
        assert not session._force_listen_pending
        queued = session._acknowledge({"input_id": "unit_001"})
        assert queued is not None and queued.frame_base64 == fresh
        assert session._loop is not None
        asyncio.run_coroutine_threadsafe(session._send_unit(queued), session._loop).result(timeout=2)
        assert wire.messages[-1]["input"]["video_frames"] == [fresh]
        assert wire.messages[-1]["input"]["audio_base64"] == AUDIO
        assert "force_listen" not in wire.messages[-1]["input"]
        session._acknowledge({"input_id": "unit_002"})
        hub.continue_turn(sid, fresh, "检查新画面")
        assert "检查新画面" in wire.messages[-1]["content"]
        hub.send_audio_video_base64(sid, AUDIO, JPEG)
        assert wire.messages[-1]["input"]["video_frames"] == [fresh]
        session._acknowledge({"input_id": "unit_003"})
        hub.send_audio_video_base64(sid, AUDIO, JPEG)
        assert wire.messages[-1]["input"]["video_frames"] == [JPEG]
    finally:
        hub.stop(sid)


def test_legacy_google_needs_video_and_rejects_explicit_continuation(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(google_live, "websocket_connect", lambda *_args, **_kwargs: wire)
    hub = LiveVideoHub(lambda _event: None)
    sid = hub.start(config(True, False))
    try:
        with pytest.raises(ValueError, match="JPEG"):
            hub.send_audio_video_base64(sid, AUDIO, "")
        with pytest.raises(ValueError, match="普通双工"):
            hub.continue_turn(sid, JPEG, "继续")
        assert len(wire.messages) == 1
    finally:
        hub.stop(sid)


@pytest.mark.parametrize("bad_frame", ["", "%%%", "AQID"])
def test_bad_frame_never_starts_a_turn(monkeypatch: pytest.MonkeyPatch, bad_frame: str) -> None:
    wire = Wire()
    monkeypatch.setattr(google_live, "websocket_connect", lambda *_args, **_kwargs: wire)
    hub = LiveVideoHub(lambda _event: None)
    sid = hub.start(config(True))
    try:
        with pytest.raises(ValueError):
            hub.continue_turn(sid, bad_frame, "继续")
        assert len(wire.messages) == 1
    finally:
        hub.stop(sid)


def test_rpc_turn_fields_and_frame_wait_bound(monkeypatch: pytest.MonkeyPatch) -> None:
    handlers: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {}
    server = Mock()
    server.method.side_effect = lambda name: lambda handler: handlers.setdefault(name, handler)
    manager = Mock()
    monkeypatch.setattr(adapter, "HUB", None)
    adapter.register(server, manager)
    hub = Mock()
    monkeypatch.setattr(adapter, "HUB", hub)
    capture = Mock(return_value={"index": 9})
    monkeypatch.setattr(adapter, "capture_live_frame", capture)
    handlers["live.video.push"]({"sessionId": "s", "audioBase64": AUDIO})
    hub.send_audio_video_base64.assert_called_once_with("s", AUDIO, "")
    handlers["live.video.instruction"]({"sessionId": "s", "text": "目标", "frameBase64": JPEG})
    hub.send_instruction.assert_called_once_with("s", "目标", JPEG)
    handlers["live.video.continue"]({"sessionId": "s", "prompt": "下一步", "frameBase64": JPEG})
    hub.continue_turn.assert_called_once_with("s", JPEG, "下一步")
    handlers["live.video.frame"]({"deviceId": "demo", "timeoutMs": 400})
    capture.assert_called_once_with(manager.get.return_value, after_index=-1, after_ts=0, timeout_seconds=0.4)
    for invalid in (True, -1, 601, "400", 0.5):
        with pytest.raises(ValueError, match="timeoutMs"):
            handlers["live.video.frame"]({"deviceId": "demo", "timeoutMs": invalid})
