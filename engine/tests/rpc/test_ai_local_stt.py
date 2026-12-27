"""本地语音 RPC：状态、后台下载进度与本地 ai.stt 不要求 Base URL。"""

from __future__ import annotations

import base64
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core import local_stt
from gamepilot.protocol import (
    METHOD_AI_STT,
    METHOD_AI_STT_LOCAL_INSTALL,
    METHOD_AI_STT_LOCAL_STATUS,
    NOTIFY_AI_STT_LOCAL_PROGRESS,
)
from gamepilot.rpc import ai


class FakeServer:
    def __init__(self) -> None:
        self.handlers: dict[str, Any] = {}
        self.notifications: list[tuple[str, dict[str, Any]]] = []

    def method(self, name: str):  # type: ignore[no-untyped-def]
        def decorator(function: Any) -> Any:
            self.handlers[name] = function
            return function

        return decorator

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self.notifications.append((method, params))


def wait_for(predicate: Any, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("等待超时")


def test_local_status_lists_models_and_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer()
    ai.register(server, None)  # type: ignore[arg-type]
    monkeypatch.setattr(local_stt, "catalog", lambda: [{"spec": "sensevoice:int8", "installed": False}])
    monkeypatch.setattr(local_stt, "runtime_available", lambda: True)

    result = server.handlers[METHOD_AI_STT_LOCAL_STATUS]({})

    assert result == {
        "models": [{"spec": "sensevoice:int8", "installed": False}],
        "runtimeAvailable": True,
    }


def test_local_install_runs_in_background_and_reports_ready(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    server = FakeServer()
    ai.register(server, None)  # type: ignore[arg-type]
    release = threading.Event()
    started = threading.Event()
    monkeypatch.setattr(local_stt, "model_spec", lambda value: value)
    monkeypatch.setattr(local_stt, "installed", lambda _spec: False)

    def fake_install(spec: str, progress: Any) -> Path:
        assert spec == "sensevoice:int8"
        progress(0.5)
        started.set()
        release.wait(2)
        return Path("/tmp/model")

    prepared = []
    monkeypatch.setattr(local_stt, "prepare", prepared.append)
    monkeypatch.setattr(local_stt, "install", fake_install)
    result = server.handlers[METHOD_AI_STT_LOCAL_INSTALL]({"spec": "sensevoice:int8"})

    assert result == {"started": True}
    assert started.wait(2)
    wait_for(lambda: any(method == NOTIFY_AI_STT_LOCAL_PROGRESS for method, _ in server.notifications))
    release.set()
    wait_for(
        lambda: any(
            params.get("state") == "ready"
            for method, params in server.notifications
            if method == NOTIFY_AI_STT_LOCAL_PROGRESS
        )
    )
    assert prepared == ["sensevoice:int8"]
    assert (NOTIFY_AI_STT_LOCAL_PROGRESS, {"spec": "sensevoice:int8", "state": "loading", "progress": 100}) in server.notifications
    assert (NOTIFY_AI_STT_LOCAL_PROGRESS, {"spec": "sensevoice:int8", "state": "ready", "progress": 100}) in server.notifications


def test_local_stt_does_not_require_base_url(monkeypatch: pytest.MonkeyPatch) -> None:
    server = FakeServer()
    ai.register(server, None)  # type: ignore[arg-type]
    monkeypatch.setattr(local_stt, "transcribe", lambda spec, audio, language="": "本地识别")
    encoded = base64.b64encode(b"RIFFfake").decode("ascii")

    result = server.handlers[METHOD_AI_STT](
        {
            "baseUrl": "",
            "apiKey": "",
            "model": "sensevoice:int8",
            "protocol": "local",
            "language": "zh",
            "audioBase64": encoded,
        }
    )

    assert result["text"] == "本地识别"
    assert result["protocol"] == "local"
    assert result["model"] == "sensevoice:int8"


def test_auto_protocol_with_local_model_does_not_require_base_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    server = FakeServer()
    ai.register(server, None)  # type: ignore[arg-type]
    monkeypatch.setattr(local_stt, "transcribe", lambda spec, audio, language="": "本地识别")
    encoded = base64.b64encode(b"RIFFfake").decode("ascii")

    result = server.handlers[METHOD_AI_STT](
        {
            "model": "sensevoice:int8",
            "protocol": "auto",
            "audioBase64": encoded,
        }
    )

    assert result["protocol"] == "local"
    assert result["text"] == "本地识别"
