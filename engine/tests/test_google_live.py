"""Google Gemini Live wire protocol, media conversion and tool round trips."""

from __future__ import annotations

import asyncio
import base64
import json
import struct
import time
from array import array
from collections.abc import AsyncIterator
from typing import Any, ClassVar

import pytest

from gamepilot.core import google_live
from gamepilot.core.google_live import (
    build_google_live_url,
    float32le_to_pcm16,
    friendly_google_error,
    google_setup_message,
    google_tool_event,
    google_tool_response,
    normalize_google_event,
)
from gamepilot.core.live_video import LiveVideoConfig, LiveVideoHub


class FakeSocket:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.incoming: asyncio.Queue[str | None] = asyncio.Queue()
        self.loop: asyncio.AbstractEventLoop | None = None
        self.closed = False

    async def send(self, message: str) -> None:
        self.loop = asyncio.get_running_loop()
        payload = json.loads(message)
        self.sent.append(payload)
        if "setup" in payload:
            await self.incoming.put(json.dumps({"setupComplete": {}}))

    def push(self, payload: dict[str, Any]) -> None:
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

    def __init__(self, url: str, **kwargs: Any) -> None:
        type(self).calls.append({"url": url, **kwargs})

    async def __aenter__(self) -> FakeSocket:
        type(self).socket = FakeSocket()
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


def config() -> LiveVideoConfig:
    return LiveVideoConfig(
        api_key="AQ.test-ephemeral",
        base_url="https://generativelanguage.googleapis.com",
        model="gemini-live-1",
        system_prompt="你是游戏助手",
    )


def test_builds_google_endpoints_for_ephemeral_and_api_key() -> None:
    ephemeral = build_google_live_url(
        "https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta."
        "GenerativeService.BidiGenerateContentConstrained",
        "AQ.test-token",
    )
    assert ephemeral.startswith(
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta."
        "GenerativeService.BidiGenerateContentConstrained?access_token="
    )
    assert "test-token" in ephemeral
    standard = build_google_live_url("https://generativelanguage.googleapis.com", "AQ.test-key")
    assert standard.endswith("GenerativeService.BidiGenerateContent?key=AQ.test-key")
    with pytest.raises(ValueError):
        build_google_live_url("https://api.modelbest.cn", "AQ.test-token")


def test_translates_google_quota_and_connection_errors() -> None:
    quota = friendly_google_error(
        "received 1011 (internal error) You exceeded your current quota, please check your plan "
        "and billing details. For more information on this error, head to: https://example.invalid"
    )
    assert "配额已用完" in quota
    assert "1011" not in quota and "exceeded your current quota" not in quota
    assert "AI Studio" in quota
    assert "当前配置是 Google Live" in quota and "小钢炮" in quota
    assert "鉴权失败" in friendly_google_error("API key not valid. Please pass a valid API key.")
    assert "请求过于频繁" in friendly_google_error("429 Too Many Requests")
    assert "模型不可用" in friendly_google_error("models/gemini-live is not found for API version")
    assert "超时" in friendly_google_error("timed out waiting for setupComplete")
    assert "网络连接失败" in friendly_google_error("getaddrinfo failed")
    assert "暂时不可用" in friendly_google_error("unexpected internal error")
    assert friendly_google_error("额度不足") == "额度不足"


def test_google_error_event_uses_friendly_message() -> None:
    payloads = normalize_google_event(
        {"error": {"code": 429, "message": "You exceeded your current quota, please check your plan"}}
    )
    assert payloads == [
        {
            "type": "error",
            "code": "429",
            "message": "当前配置是 Google Live：配额已用完或该 Key 未开通计费，请到 Google AI Studio / Cloud 检查额度；若要用 ModelBest 小钢炮，请在「设置 → 语音 → 双工模型」切换配置",
        }
    ]


def test_converts_float32_microphone_to_signed_pcm16() -> None:
    source = b"".join(struct.pack("<f", value) for value in (0.0, 0.5, -0.5, 1.0, -1.0))
    out = array("h")
    out.frombytes(float32le_to_pcm16(source))
    assert list(out) == [0, 16384, -16384, 32767, -32767]
    with pytest.raises(ValueError):
        float32le_to_pcm16(b"bad")


def test_setup_uses_audio_transcription_and_google_function_schemas() -> None:
    setup = google_setup_message(config())["setup"]
    assert setup["model"] == "models/gemini-live-1"
    assert setup["generationConfig"] == {"responseModalities": ["AUDIO"]}
    assert setup["systemInstruction"] == {"parts": [{"text": "你是游戏助手"}]}
    assert setup["outputAudioTranscription"] == {}
    assert setup["realtimeInputConfig"] == {
        "automaticActivityDetection": {
            "startOfSpeechSensitivity": "START_SENSITIVITY_LOW",
            "endOfSpeechSensitivity": "END_SENSITIVITY_LOW",
            "silenceDurationMs": 800,
        },
        "activityHandling": "NO_INTERRUPTION",
    }
    declarations = setup["tools"][0]["functionDeclarations"]
    assert {
        "tap_screen",
        "delegate_task",
        "key_down",
        "task_control",
        "android_key",
        "windows_shortcut",
        "macos_shortcut",
        "ios_key",
        "mouse_scroll",
    } <= {
        item["name"] for item in declarations
    }
    assert all(item["behavior"] == "NON_BLOCKING" for item in declarations)
    tap = next(item for item in declarations if item["name"] == "tap_screen")
    assert tap["parameters"]["type"] == "OBJECT"
    assert tap["parameters"]["properties"]["point"]["type"] == "STRING"
    assert "additionalProperties" not in tap["parameters"]


def test_normalizes_google_audio_transcript_interrupt_and_tool_messages() -> None:
    encoded = base64.b64encode(b"pcm16").decode("ascii")
    payloads = normalize_google_event(
        {
            "serverContent": {
                "modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": encoded}}]},
                "outputTranscription": {"text": "你好"},
                "turnComplete": True,
            }
        }
    )
    assert payloads == [
        {"type": "audio", "audioBase64": encoded, "sampleRate": 24_000, "encoding": "pcm16le"},
        {"type": "text", "text": "你好", "endOfTurn": False},
        {"type": "turn_completed"},
    ]
    assert normalize_google_event({"serverContent": {"interrupted": True}}) == [{"type": "interrupted"}]
    tap = google_tool_event(
        {"id": "call-1", "name": "tap_screen", "args": {"point": "0.2,0.8", "button": "right"}}, "x"
    )
    assert tap["type"] == "tool_call"
    assert json.loads(tap["arguments"]) == {"x": 0.2, "y": 0.8, "button": "right"}
    invalid = google_tool_event({"id": "bad", "name": "tap_screen", "args": {"point": "nope"}}, "x")
    assert invalid["type"] == "tool_error" and invalid["ok"] is False
    response = google_tool_response("call-1", "press_key", '{"status":"ok"}')
    sent = response["toolResponse"]["functionResponses"][0]
    assert sent == {
        "id": "call-1",
        "name": "press_key",
        "response": {"status": "ok"},
        "scheduling": "INTERRUPT",
    }


def test_hub_routes_google_live_audio_video_tools_interrupt_and_close(monkeypatch: pytest.MonkeyPatch) -> None:
    FakeConnection.calls = []
    monkeypatch.setattr(google_live, "websocket_connect", fake_connect)
    events: list[dict[str, Any]] = []
    hub = LiveVideoHub(events.append)
    session_id = hub.start(config())
    socket = FakeConnection.socket
    assert FakeConnection.calls[0]["url"].startswith("wss://generativelanguage.googleapis.com/")
    assert socket.sent[0]["setup"]["model"] == "models/gemini-live-1"
    assert any(event.get("type") == "ready" for event in events)

    pcm = struct.pack("<ff", 0.5, -0.5)
    frame = b"\xff\xd8\xff\xd9"
    hub.send_audio_video_base64(
        session_id, base64.b64encode(pcm).decode(), base64.b64encode(frame).decode()
    )
    realtime = [item["realtimeInput"] for item in socket.sent if "realtimeInput" in item]
    assert realtime[0]["audio"]["mimeType"] == "audio/pcm;rate=16000"
    decoded = array("h")
    decoded.frombytes(base64.b64decode(realtime[0]["audio"]["data"]))
    assert list(decoded) == [16384, -16384]
    assert realtime[1]["video"] == {
        "data": base64.b64encode(frame).decode(),
        "mimeType": "image/jpeg",
    }

    encoded = base64.b64encode(b"answer").decode()
    socket.push(
        {
            "serverContent": {
                "modelTurn": {
                    "parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": encoded}}]
                },
                "outputTranscription": {"text": "收到"},
            }
        }
    )
    socket.push({"serverContent": {"turnComplete": True}})
    assert wait_for(events, "audio")["encoding"] == "pcm16le"
    assert any(event.get("text") == "收到" for event in events)
    wait_for(events, "turn_completed")

    socket.push(
        {"toolCall": {"functionCalls": [{"id": "call-1", "name": "press_key", "args": {"key": "w"}}]}}
    )
    called = wait_for(events, "tool_call")
    assert json.loads(called["arguments"]) == {"key": "w"}
    hub.send_tool_result(session_id, "call-1", '{"status":"ok","result":"done"}')
    response = next(item for item in socket.sent if "toolResponse" in item)
    assert response["toolResponse"]["functionResponses"][0]["response"]["result"] == "done"
    hub.send_task_outcome(session_id, "task-1", "failed", "没能读到画面")
    notice = socket.sent[-1]["realtimeInput"]["text"]
    assert json.loads(notice.split("\n", 1)[1]) == {
        "taskId": "task-1", "status": "failed", "result": "没能读到画面",
    }
    assert sum("toolResponse" in item for item in socket.sent) == 1

    assert hub.push_frame(session_id, base64.b64encode(frame).decode()) is True
    assert socket.sent[-1]["realtimeInput"]["video"]["data"] == base64.b64encode(frame).decode()
    hub.send_brain_notice(session_id, "n1", "先确认当前画面上的按钮位置")
    brain_notice = socket.sent[-1]["realtimeInput"]["text"]
    assert brain_notice.startswith("【GamePilot 实时双脑内部提示】")
    assert "先确认当前画面上的按钮位置" in brain_notice
    assert hub.push_frame(session_id, base64.b64encode(frame).decode()) is True

    hub.send_instruction(session_id, "打开设置")
    instruction = socket.sent[-1]["realtimeInput"]["text"]
    assert instruction.startswith("【GamePilot 用户文字指令】")
    assert "打开设置" in instruction
    assert "后台任务结果" not in instruction

    before = len(events)
    hub.interrupt(session_id)
    wait_for(events, "interrupted", after=before)
    assert any(
        item.get("clientContent") == {"turns": [], "turnComplete": False} for item in socket.sent
    )
    socket.push({"serverContent": {"turnComplete": True}})
    wait_for(events, "turn_completed", after=before)
    hub.stop(session_id)
    assert socket.closed is True
    assert hub._sessions == {}

def test_dual_brain_hides_delegate_and_task_control_tools() -> None:
    from gamepilot.core.live_video import _session_init, _session_tools

    dual = LiveVideoConfig(
        api_key="AQ.test-ephemeral",
        base_url="https://generativelanguage.googleapis.com",
        model="gemini-live-1",
        system_prompt="你是游戏助手",
        dual_brain=True,
    )
    legacy = LiveVideoConfig(
        api_key="AQ.test-ephemeral",
        base_url="https://generativelanguage.googleapis.com",
        model="gemini-live-1",
        system_prompt="你是游戏助手",
    )
    dual_decls = {
        item["name"]
        for item in google_setup_message(dual)["setup"]["tools"][0]["functionDeclarations"]
    }
    legacy_decls = {
        item["name"]
        for item in google_setup_message(legacy)["setup"]["tools"][0]["functionDeclarations"]
    }
    assert "tap_screen" in dual_decls
    assert "delegate_task" not in dual_decls
    assert "task_control" not in dual_decls
    assert {"delegate_task", "task_control"} <= legacy_decls
    for cfg, hidden in ((dual, True), (legacy, False)):
        names = {tool["function"]["name"] for tool in _session_tools(cfg)}
        initialized = {
            tool["function"]["name"]
            for tool in json.loads(_session_init(cfg))["payload"]["system"]["tools"]
        }
        assert initialized == names
        assert ("delegate_task" in names) is not hidden
        assert ("task_control" in names) is not hidden
