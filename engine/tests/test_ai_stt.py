"""AI 语音转文字：三种协议（OpenAI 转写 / DeepSeek ASR / 多模态对话听写）。"""

from __future__ import annotations

import base64
from typing import Any

import pytest

from gamepilot.core import ai_stt


class FakeResponse:
    def __init__(self, payload: Any = None, status_code: int = 200, text: str = "") -> None:
        self._payload = payload if payload is not None else {}
        self.status_code = status_code
        self.text = text
        self.reason = "OK" if status_code < 400 else "Bad"

    def json(self) -> Any:
        return self._payload


def test_protocol_resolution_and_urls() -> None:
    assert ai_stt.resolve_protocol("auto", "https://api.openai.com/v1", "whisper-1") == "openai"
    assert ai_stt.resolve_protocol("auto", "https://api.deepseek.com", "deepseek-flash") == "deepseek"
    assert ai_stt.resolve_protocol("auto", "https://tokenapi.example.com", "gemini/gemini-3.1-flash-lite") == "chat"
    assert ai_stt.resolve_protocol("openai", "https://tokenapi.example.com", "gemini/x") == "openai"
    assert ai_stt.transcriptions_url("https://api.openai.com/v1") == "https://api.openai.com/v1/audio/transcriptions"
    assert ai_stt.deepseek_asr_url("https://api.deepseek.com") == "https://api.deepseek.com/v1/tools/asr"
    assert ai_stt.deepseek_asr_url("https://api.deepseek.com/v1") == "https://api.deepseek.com/v1/tools/asr"
    assert ai_stt.resolve_protocol("local", "", "whisper:small") == "local"
    assert ai_stt.resolve_protocol("auto", "", "sensevoice:int8") == "local"
    assert ai_stt.resolve_protocol("auto", "https://tokenapi.example.com", "whisper:small") == "local"


def test_local_protocol_does_not_need_base_url(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_transcribe(spec: str, audio: bytes, *, language: str = "") -> str:
        captured.update(spec=spec, audio=audio, language=language)
        return "本地识别"

    monkeypatch.setattr(ai_stt.local_stt, "transcribe", fake_transcribe)
    result = ai_stt.transcribe(
        base_url="",
        api_key="",
        model="whisper:small",
        audio=b"RIFFfake",
        protocol="local",
        language="zh",
    )

    assert captured == {"spec": "sensevoice:int8", "audio": b"RIFFfake", "language": "zh"}
    assert result["text"] == "本地识别"
    assert result["protocol"] == "local"
    assert result["model"] == "sensevoice:int8"


def test_openai_transcription_multipart(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_post(url: str, **kwargs: Any) -> FakeResponse:
        captured["url"] = url
        captured.update(kwargs)
        return FakeResponse({"text": "打开设置"})

    monkeypatch.setattr(ai_stt.requests, "post", fake_post)
    result = ai_stt.transcribe(
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        model="whisper-1",
        audio=b"RIFFfake",
        protocol="auto",
        language="zh",
    )

    assert captured["url"] == "https://api.openai.com/v1/audio/transcriptions"
    assert captured["data"] == {"model": "whisper-1", "response_format": "json", "language": "zh"}
    assert captured["headers"]["Authorization"] == "Bearer sk-test"
    assert result["text"] == "打开设置"
    assert result["protocol"] == "openai"


def test_deepseek_asr_has_no_model_field(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_post(url: str, **kwargs: Any) -> FakeResponse:
        captured["url"] = url
        captured.update(kwargs)
        return FakeResponse({"text": "继续"})

    monkeypatch.setattr(ai_stt.requests, "post", fake_post)
    result = ai_stt.transcribe(
        base_url="https://api.deepseek.com",
        api_key="sk-test",
        model="",
        audio=b"RIFFfake",
        protocol="deepseek",
    )

    assert captured["url"] == "https://api.deepseek.com/v1/tools/asr"
    assert captured["data"] == {}
    assert result["text"] == "继续"
    assert result["protocol"] == "deepseek"


def test_chat_audio_transcription(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    def fake_post(url: str, **kwargs: Any) -> FakeResponse:
        captured["url"] = url
        captured.update(kwargs)
        return FakeResponse({"choices": [{"message": {"content": "开始游戏"}}]})

    monkeypatch.setattr(ai_stt.requests, "post", fake_post)
    result = ai_stt.transcribe(
        base_url="https://tokenapi.example.com",
        api_key="sk-test",
        model="gemini/gemini-3.1-flash-lite",
        audio=b"RIFFfake",
        protocol="auto",
    )

    assert captured["url"] == "https://tokenapi.example.com/chat/completions"
    content = captured["json"]["messages"][0]["content"]
    audio_part = next(part for part in content if part["type"] == "input_audio")
    assert audio_part["input_audio"]["format"] == "wav"
    assert base64.b64decode(audio_part["input_audio"]["data"]) == b"RIFFfake"
    assert result["text"] == "开始游戏"
    assert result["protocol"] == "chat"


def test_stt_http_error_mentions_status(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        ai_stt.requests,
        "post",
        lambda *_args, **_kwargs: FakeResponse(status_code=401, text='{"error":"bad key"}'),
    )
    with pytest.raises(RuntimeError, match="401"):
        ai_stt.transcribe(
            base_url="https://api.openai.com/v1",
            api_key="bad",
            model="whisper-1",
            audio=b"RIFFfake",
            protocol="openai",
        )


def test_empty_audio_is_rejected() -> None:
    with pytest.raises(ValueError, match="音频为空"):
        ai_stt.transcribe(
            base_url="https://api.openai.com/v1",
            api_key="",
            model="whisper-1",
            audio=b"",
            protocol="openai",
        )
