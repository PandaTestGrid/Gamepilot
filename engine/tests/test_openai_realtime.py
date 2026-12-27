"""OpenAI Realtime wire contract with a fake WebSocket; no live credentials or devices."""

from __future__ import annotations

import asyncio
import base64
import json
import struct
import time
from collections.abc import Callable
from typing import Any

import pytest

from gamepilot.core import openai_realtime
from gamepilot.core.live_video import LiveVideoConfig, LiveVideoHub
from gamepilot.core.openai_realtime import (
    OpenAIRealtimeSession,
    build_openai_realtime_url,
    friendly_openai_error,
    is_openai_realtime,
    openai_headers,
    openai_session_update,
    openai_tools,
    resample_16k_float32le_to_24k_pcm16,
    uses_legacy_schema,
)

JPEG = base64.b64encode(b"\xff\xd8\xff\xd9").decode()
FRESH = base64.b64encode(b"\xff\xd8fresh\xff\xd9").decode()
AUDIO = base64.b64encode(struct.pack("<f", 0.25) * 2048).decode()
PCM_OUT = base64.b64encode(struct.pack("<h", 1000) * 240).decode()


class Wire:
    """Fake Realtime socket that acknowledges session.update and exposes a push-driven inbox."""

    def __init__(self) -> None:
        self.messages: list[dict[str, Any]] = []
        self.inbox: asyncio.Queue[str | None] = asyncio.Queue()
        self.loop: asyncio.AbstractEventLoop | None = None

    async def __aenter__(self) -> Wire:
        self.loop = asyncio.get_running_loop()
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
        if item.get("type") == "session.update":
            self.inbox.put_nowait(json.dumps({"type": "session.updated", "session": {}}))

    def push(self, payload: dict[str, Any]) -> None:
        assert self.loop is not None
        self.loop.call_soon_threadsafe(self.inbox.put_nowait, json.dumps(payload, ensure_ascii=False))

    async def close(self, **_kwargs: object) -> None:
        self.inbox.put_nowait(None)


def config(model: str = "gpt-realtime", *, direct: bool = True) -> LiveVideoConfig:
    return LiveVideoConfig(
        api_key="test-only",
        base_url="https://api.openai.com/v1",
        model=model,
        system_prompt="你是游戏助手",
        dual_brain=direct,
    )


def wait_until(predicate: Callable[[], bool], timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("等待条件超时")


def wait_event(events: list[dict[str, Any]], event_type: str, after: int = 0, timeout: float = 2.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for event in events[after:]:
            if event.get("type") == event_type:
                return event
        time.sleep(0.01)
    raise AssertionError(f"未收到事件 {event_type}: {events!r}")


def test_routes_openai_hosts_and_models_but_keeps_existing_providers() -> None:
    assert is_openai_realtime("https://api.openai.com/v1", "gpt-realtime")
    assert is_openai_realtime("wss://api.openai.com/v1/realtime", "gpt-4o-realtime-preview")
    assert is_openai_realtime("https://gateway.example/v1", "gpt-4o-mini-realtime-preview")
    assert is_openai_realtime("https://gateway.example/v1", "openai-realtime")
    assert not is_openai_realtime("https://api.modelbest.cn", "gpt-realtime")
    assert not is_openai_realtime("https://generativelanguage.googleapis.com", "gpt-realtime")
    assert not is_openai_realtime("https://api.modelbest.cn", "MiniCPM-o-5.5")
    assert not is_openai_realtime("https://gateway.example/v1", "deepseek-v4")
    assert not is_openai_realtime("", "gpt-realtime")


def test_builds_realtime_urls_and_auth_headers() -> None:
    assert build_openai_realtime_url("https://api.openai.com/v1", "gpt-realtime") == (
        "wss://api.openai.com/v1/realtime?model=gpt-realtime"
    )
    assert build_openai_realtime_url("https://api.openai.com", "gpt-realtime") == (
        "wss://api.openai.com/v1/realtime?model=gpt-realtime"
    )
    assert build_openai_realtime_url("wss://api.openai.com/v1/realtime?model=old", "gpt-realtime") == (
        "wss://api.openai.com/v1/realtime?model=gpt-realtime"
    )
    assert build_openai_realtime_url("https://gw.example/openai/v1", "gpt-realtime") == (
        "wss://gw.example/openai/v1/realtime?model=gpt-realtime"
    )
    assert build_openai_realtime_url("wss://gw.example/v1/realtime?foo=1", "gpt-realtime") == (
        "wss://gw.example/v1/realtime?foo=1&model=gpt-realtime"
    )
    with pytest.raises(ValueError):
        build_openai_realtime_url("ftp://api.openai.com/v1", "gpt-realtime")

    ga = openai_headers("gpt-realtime", "sk-test")
    assert ga == {"Authorization": "Bearer sk-test"}
    legacy = openai_headers("gpt-4o-realtime-preview", "sk-test")
    assert legacy == {"Authorization": "Bearer sk-test", "OpenAI-Beta": "realtime=v1"}
    assert uses_legacy_schema("gpt-4o-mini-realtime-preview") is True
    assert uses_legacy_schema("gpt-realtime") is False


def test_resamples_float32_16k_to_pcm16_24k() -> None:
    source = struct.pack("<f", 0.25) * 1600
    converted = resample_16k_float32le_to_24k_pcm16(source)
    assert len(converted) == 2400 * 2
    values = struct.unpack("<" + "h" * 10, converted[:20])
    assert all(abs(value - 8192) <= 1 for value in values)
    assert resample_16k_float32le_to_24k_pcm16(b"") == b""
    assert resample_16k_float32le_to_24k_pcm16(struct.pack("<f", 2.0) * 100)[:2] == struct.pack("<h", 32767)
    assert resample_16k_float32le_to_24k_pcm16(struct.pack("<f", -2.0) * 100)[:2] == struct.pack("<h", -32767)


def test_setup_uses_flat_tools_and_schema_by_model() -> None:
    direct = openai_session_update(config("gpt-realtime", direct=True))["session"]
    assert direct["type"] == "realtime"
    assert direct["instructions"] == "你是游戏助手"
    assert direct["output_modalities"] == ["audio"]
    assert direct["audio"]["input"] == {
        "format": {"type": "audio/pcm", "rate": 24_000},
        "turn_detection": {"type": "server_vad", "threshold": 0.5, "prefix_padding_ms": 300, "silence_duration_ms": 500},
    }
    assert direct["audio"]["output"] == {"format": {"type": "audio/pcm", "rate": 24_000}, "voice": "alloy"}
    assert all("function" not in tool for tool in direct["tools"])
    names = {tool["name"] for tool in direct["tools"]}
    assert {"tap_screen", "say", "done", "noop"} <= names
    assert "delegate_task" not in names and "task_control" not in names
    tap = next(tool for tool in direct["tools"] if tool["name"] == "tap_screen")
    assert tap["parameters"]["required"] == ["point"]

    legacy = openai_session_update(config("gpt-4o-realtime-preview", direct=False))["session"]
    assert legacy["modalities"] == ["audio"]
    assert legacy["input_audio_format"] == "pcm16"
    assert legacy["output_audio_format"] == "pcm16"
    assert "audio" not in legacy
    names = {tool["name"] for tool in legacy["tools"]}
    assert {"delegate_task", "task_control", "press_key"} <= names
    assert not {"say", "done", "noop"} & names

    flattened = openai_tools([
        {"type": "function", "function": {"name": "one", "description": "d", "parameters": {"type": "object"}}},
        {"type": "function", "function": {"name": "two"}},
        {"type": "other", "name": "skip"},
    ])
    assert flattened == [
        {"type": "function", "name": "one", "description": "d", "parameters": {"type": "object"}},
        {"type": "function", "name": "two"},
    ]


def test_friendly_errors_translate_known_failures() -> None:
    assert "鉴权" in friendly_openai_error("Incorrect API key provided")
    assert "配额" in friendly_openai_error("insufficient_quota")
    assert "模型不可用" in friendly_openai_error("model_not_found")
    assert "画面输入" in friendly_openai_error("Invalid value for 'input_image'")
    assert "超时" in friendly_openai_error("timed out")
    assert "网络" in friendly_openai_error("getaddrinfo failed")
    assert friendly_openai_error("服务暂不可用") == "服务暂不可用"
    assert friendly_openai_error("boom") == "OpenAI Realtime 服务返回错误，请稍后重试"


def test_hub_routes_direct_openai_audio_frames_tools_and_continuation(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(openai_realtime, "websocket_connect", lambda *_args, **_kwargs: wire)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    sid = hub.start(config())
    try:
        session = hub._get(sid)
        assert isinstance(session, OpenAIRealtimeSession)
        assert wire.messages[0]["type"] == "session.update"
        assert wire.messages[0]["session"]["tools"]

        hub.send_audio_video_base64(sid, AUDIO, JPEG)
        append = wire.messages[-1]
        assert append["type"] == "input_audio_buffer.append"
        assert len(base64.b64decode(append["audio"])) == 6144

        wire.push({"type": "input_audio_buffer.speech_started"})
        wait_event(events, "interrupted")
        wait_until(lambda: any(item.get("type") == "conversation.item.create" for item in wire.messages))
        image_item = next(item for item in wire.messages if item.get("type") == "conversation.item.create")
        parts = image_item["item"]["content"]
        assert parts[0] == {"type": "input_image", "image_url": f"data:image/jpeg;base64,{JPEG}"}
        assert parts[1] == {"type": "input_text", "text": "[实时画面]"}

        assert hub.push_frame(sid, FRESH) is True
        wire.push({"type": "input_audio_buffer.speech_started"})
        wait_until(lambda: sum(1 for item in wire.messages if item.get("type") == "conversation.item.create") >= 2)
        items = [item for item in wire.messages if item.get("type") == "conversation.item.create"]
        assert items[-1]["item"]["content"][0]["image_url"].endswith(FRESH)

        before = len(wire.messages)
        wire.push({"type": "response.created", "response": {"id": "r1"}})
        wire.push({"type": "response.output_audio.delta", "response_id": "r1", "delta": PCM_OUT})
        wire.push({"type": "response.output_audio_transcript.delta", "response_id": "r1", "delta": "你好"})
        wire.push({"type": "response.done", "response": {"id": "r1", "output": []}})
        wait_event(events, "turn_completed")
        audio = wait_event(events, "audio")
        assert audio == {"sessionId": sid, "type": "audio", "audioBase64": PCM_OUT, "sampleRate": 24_000, "encoding": "pcm16le"}
        text = wait_event(events, "text")
        assert text["text"] == "你好"
        assert all(item.get("type") != "response.create" for item in wire.messages[before:])

        before_call = len(events)
        wire.push({"type": "response.created", "response": {"id": "r2"}})
        wire.push({"type": "response.output_item.added", "response_id": "r2", "item": {
            "type": "function_call", "id": "item-1", "call_id": "call-1", "name": "tap_screen", "arguments": "",
        }})
        wire.push({"type": "response.function_call_arguments.delta", "response_id": "r2", "item_id": "item-1", "delta": '{"point":'})
        wire.push({"type": "response.function_call_arguments.done", "response_id": "r2", "item_id": "item-1", "arguments": '{"point":"0.2,0.8","button":"right"}'})
        wire.push({
            "type": "response.output_item.added", "response_id": "r2",
            "item": {"type": "function_call", "id": "item-2", "call_id": "call-2", "name": "press_key", "arguments": ""},
        })
        wire.push({
            "type": "response.output_item.done", "response_id": "r2",
            "item": {"type": "function_call", "id": "item-2", "call_id": "call-2", "name": "press_key", "arguments": '{"key":"ENTER"}'},
        })
        wire.push({
            "type": "response.output_item.added", "response_id": "r2",
            "item": {"type": "function_call", "id": "item-3", "call_id": "call-3", "name": "tap_screen", "arguments": ""},
        })
        wire.push({
            "type": "response.output_item.done", "response_id": "r2",
            "item": {"type": "function_call", "id": "item-3", "call_id": "call-3", "name": "tap_screen", "arguments": '{"point":"nope"}'},
        })
        wire.push({"type": "response.done", "response": {"id": "r2", "output": []}})
        wait_event(events, "turn_completed", after=before_call)
        wait_until(lambda: sum(1 for event in events[before_call:] if event.get("type") == "tool_call") == 2)
        calls = [event for event in events[before_call:] if event.get("type") == "tool_call"]
        assert calls[0]["toolCallId"] == "call-1" and calls[0]["toolName"] == "tap_screen"
        assert json.loads(calls[0]["arguments"]) == {"x": 0.2, "y": 0.8, "button": "right"}
        assert calls[1]["toolCallId"] == "call-2" and calls[1]["toolName"] == "press_key"
        assert json.loads(calls[1]["arguments"]) == {"key": "ENTER"}
        error = wait_event(events, "tool_error", after=before_call)
        assert error["toolCallId"] == "call-3" and "点击" in error["message"]

        before_result = len(wire.messages)
        hub.send_tool_result(sid, "call-1", '{"status":"ok"}')
        result = wire.messages[before_result:]
        assert len(result) == 1
        assert result[0] == {
            "type": "conversation.item.create",
            "item": {"type": "function_call_output", "call_id": "call-1", "output": '{"status":"ok"}'},
        }
        with pytest.raises(RuntimeError):
            hub.send_tool_result(sid, "call-1", '{"status":"ok"}')

        before_continue = len(wire.messages)
        hub.continue_turn(sid, FRESH, "第 1 步")
        sent = wire.messages[before_continue:]
        assert [item["type"] for item in sent] == ["conversation.item.create", "response.create"]
        assert sent[0]["item"]["content"][0] == {
            "type": "input_image", "image_url": f"data:image/jpeg;base64,{FRESH}",
        }
        assert "第 1 步" in sent[0]["item"]["content"][1]["text"]
        assert "用户新指令" not in sent[0]["item"]["content"][1]["text"]

        before_instruction = len(wire.messages)
        hub.send_instruction(sid, "打开设置", JPEG)
        sent = wire.messages[before_instruction:]
        assert [item["type"] for item in sent] == ["conversation.item.create", "response.create"]
        assert "打开设置" in sent[0]["item"]["content"][1]["text"]
        assert "用户新指令" in sent[0]["item"]["content"][1]["text"]
    finally:
        hub.stop(sid)


def test_interrupt_cancels_and_suppresses_the_old_response(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(openai_realtime, "websocket_connect", lambda *_args, **_kwargs: wire)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    sid = hub.start(config())
    try:
        session = hub._get(sid)
        assert isinstance(session, OpenAIRealtimeSession)
        wire.push({"type": "response.created", "response": {"id": "old"}})
        wait_until(lambda: session._active_response_id == "old")
        before = len(wire.messages)
        hub.interrupt(sid)
        wait_event(events, "interrupted")
        sent = wire.messages[before:]
        assert {"type": "response.cancel"} in sent
        assert {"type": "input_audio_buffer.clear"} in sent

        before_events = len(events)
        wire.push({"type": "response.output_audio.delta", "response_id": "old", "delta": PCM_OUT})
        wire.push({"type": "response.done", "response": {"id": "old", "output": []}})
        time.sleep(0.15)
        assert not [event for event in events[before_events:] if event.get("type") in {"audio", "turn_completed"}]

        before_instruction = len(wire.messages)
        hub.send_instruction(sid, "新目标", JPEG)
        sent = wire.messages[before_instruction:]
        assert [item["type"] for item in sent] == ["conversation.item.create", "response.create"]
        wire.push({"type": "response.created", "response": {"id": "new"}})
        wire.push({"type": "response.output_audio.delta", "response_id": "new", "delta": PCM_OUT})
        wire.push({"type": "response.done", "response": {"id": "new", "output": []}})
        wait_event(events, "turn_completed", after=before_events)
        wait_event(events, "audio", after=before_events)
    finally:
        hub.stop(sid)


def test_legacy_mode_auto_continues_after_tool_and_task_notice(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(openai_realtime, "websocket_connect", lambda *_args, **_kwargs: wire)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    sid = hub.start(config("gpt-4o-realtime-preview", direct=False))
    try:
        session = hub._get(sid)
        assert isinstance(session, OpenAIRealtimeSession)
        assert wire.messages[0]["session"]["input_audio_format"] == "pcm16"
        before = len(wire.messages)
        hub.send_instruction(sid, "帮我查一下", JPEG)
        sent = wire.messages[before:]
        assert [item["type"] for item in sent] == ["conversation.item.create", "response.create"]
        assert len(sent[0]["item"]["content"]) == 1
        assert sent[0]["item"]["content"][0]["type"] == "input_text"
        assert "帮我查一下" in sent[0]["item"]["content"][0]["text"]

        wire.push({"type": "response.created", "response": {"id": "r1"}})
        wire.push({"type": "response.output_item.added", "response_id": "r1", "item": {
            "type": "function_call", "id": "item-1", "call_id": "call-1", "name": "delegate_task", "arguments": "",
        }})
        wire.push({
            "type": "response.output_item.done", "response_id": "r1",
            "item": {"type": "function_call", "id": "item-1", "call_id": "call-1", "name": "delegate_task", "arguments": '{"message":"查一下"}'},
        })
        wire.push({"type": "response.done", "response": {"id": "r1", "output": []}})
        wait_event(events, "tool_call")
        wait_event(events, "turn_completed")
        before_result = len(wire.messages)
        hub.send_tool_result(sid, "call-1", '{"status":"started"}')
        sent = wire.messages[before_result:]
        assert [item["type"] for item in sent] == ["conversation.item.create", "response.create"]
        assert sent[0]["item"]["type"] == "function_call_output"
    finally:
        hub.stop(sid)


def test_cancel_errors_are_ignored_but_real_errors_end_the_session(monkeypatch: pytest.MonkeyPatch) -> None:
    wire = Wire()
    monkeypatch.setattr(openai_realtime, "websocket_connect", lambda *_args, **_kwargs: wire)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    sid = hub.start(config())
    session = hub._get(sid)
    assert isinstance(session, OpenAIRealtimeSession)
    wire.push({
        "type": "error",
        "error": {"code": "response_cancel_not_active", "message": "Cancellation failed: no active response found"},
    })
    time.sleep(0.1)
    assert not [event for event in events if event.get("type") == "error"]
    wire.push({
        "type": "error",
        "error": {"code": "invalid_request_error", "message": "Invalid value for 'input_image'"},
    })
    error = wait_event(events, "error")
    assert "画面输入" in error["message"]
    wait_until(lambda: session._thread is not None and not session._thread.is_alive())
    wait_until(lambda: sid not in hub._sessions)
    hub.stop(sid)


def test_start_rejects_auth_error_before_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    class RejectingWire(Wire):
        async def send(self, value: str) -> None:
            item = json.loads(value)
            self.messages.append(item)
            if item.get("type") == "session.update":
                self.inbox.put_nowait(json.dumps({
                    "type": "error",
                    "error": {"code": "invalid_api_key", "message": "Incorrect API key provided"},
                }))

    wire = RejectingWire()
    monkeypatch.setattr(openai_realtime, "websocket_connect", lambda *_args, **_kwargs: wire)
    hub = LiveVideoHub(lambda _event: None)
    with pytest.raises(RuntimeError, match="鉴权"):
        hub.start(config())
