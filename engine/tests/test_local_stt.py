"""本地语音识别：模型目录/下载校验/WAV 解码/转写入口（不下载真实模型）。"""

from __future__ import annotations

import hashlib
import io
import struct
import wave
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core import local_stt


def make_wav(seconds: float = 0.2, rate: int = 16000, amplitude: int = 6553) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(
            b"".join(struct.pack("<h", amplitude) for _ in range(int(rate * seconds)))
        )
    return buffer.getvalue()


def tiny_model(data: bytes = b"abcd", *, sha: str | None = None) -> local_stt.LocalModel:
    digest = sha or hashlib.sha256(data).hexdigest()
    return local_stt.LocalModel(
        folder="tiny-model",
        repo="example/tiny",
        revision="rev",
        files={"weights.bin": ("onnx/weights.bin", len(data), digest)},
    )


class FakeResponse:
    def __init__(self, data: bytes) -> None:
        self.data = data
        self.status_code = 200
        self.closed = False

    def iter_content(self, _chunk: int) -> Iterable[bytes]:
        midpoint = max(1, len(self.data) // 2)
        yield self.data[:midpoint]
        if self.data[midpoint:]:
            yield self.data[midpoint:]

    def close(self) -> None:
        self.closed = True


class FakeHttp:
    def __init__(self, response: FakeResponse) -> None:
        self.response = response
        self.urls: list[str] = []
        self.kwargs: list[dict[str, Any]] = []

    def get(self, url: str, **kwargs: Any) -> FakeResponse:
        self.urls.append(url)
        self.kwargs.append(kwargs)
        return self.response


class FakeEngine:
    def __init__(self, text: str) -> None:
        self.text = text
        self.calls: list[dict[str, Any]] = []

    def recognize(self, samples: Any, **kwargs: Any) -> str:
        self.calls.append({"samples": samples, **kwargs})
        return self.text


def test_model_catalog_and_spec() -> None:
    for spec in ("", "whisper:small", "whisper:turbo", "sensevoice:int8"):
        assert local_stt.model_spec(spec) == "sensevoice:int8"
    with pytest.raises(local_stt.LocalSttError):
        local_stt.model_spec("nope")
    specs = {item["spec"] for item in local_stt.catalog()}
    assert specs == {"sensevoice:int8"}
    model = local_stt.LOCAL_MODELS["sensevoice:int8"]
    assert set(model.files) == {"model.int8.onnx", "tokens.txt", "silero_vad.onnx"}
    assert "/istupakov/silero-vad-onnx/resolve/" in local_stt._download_url(model, "silero_vad.onnx")


def test_install_downloads_verifies_and_skips_complete_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"abcd"
    model = tiny_model(data)
    http = FakeHttp(FakeResponse(data))
    monkeypatch.setenv(local_stt.MODELS_ROOT_ENV, str(tmp_path))
    monkeypatch.setitem(local_stt.LOCAL_MODELS, "tiny:v1", model)
    monkeypatch.setattr(local_stt, "model_spec", lambda value: value or "tiny:v1")
    progress: list[float] = []

    folder = local_stt.install("tiny:v1", progress.append, http=http)

    assert (folder / "weights.bin").read_bytes() == b"abcd"
    assert local_stt.installed("tiny:v1") is True
    assert http.urls == [
        "https://huggingface.co/example/tiny/resolve/rev/onnx/weights.bin"
    ]
    assert http.kwargs[0]["stream"] is True
    assert progress[-1] == 1.0

    again = FakeHttp(FakeResponse(b"should-not-be-used"))
    local_stt.install("tiny:v1", lambda _value: None, http=again)
    assert again.urls == []

    # 相同长度的损坏文件也必须被发现和替换。
    (folder / "weights.bin").write_bytes(b"oops")
    assert not local_stt.installed("tiny:v1")
    local_stt.install("tiny:v1", http=FakeHttp(FakeResponse(data)))
    assert (folder / "weights.bin").read_bytes() == data


def test_install_rejects_bad_hash_and_leaves_no_final_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    model = tiny_model(sha="0" * 64)
    monkeypatch.setenv(local_stt.MODELS_ROOT_ENV, str(tmp_path))
    monkeypatch.setitem(local_stt.LOCAL_MODELS, "tiny:v1", model)
    monkeypatch.setattr(local_stt, "model_spec", lambda value: value or "tiny:v1")

    with pytest.raises(local_stt.LocalSttError, match="SHA-256"):
        local_stt.install("tiny:v1", http=FakeHttp(FakeResponse(b"abcd")))

    folder = local_stt.model_dir("tiny:v1")
    assert not (folder / "weights.bin").exists()
    assert not list(folder.glob("*.part"))
    assert local_stt.installed("tiny:v1") is False


def test_transcribe_uses_onnx_engine_and_language_hint(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = FakeEngine("你好")
    monkeypatch.setattr(local_stt, "installed", lambda _spec: True)
    monkeypatch.setattr(local_stt, "_load_engine", lambda _spec, _lang: engine)
    local_stt.clear_cache()

    text = local_stt.transcribe("whisper:small", make_wav(), language="zh-CN")

    assert text == "你好"
    assert engine.calls[0]["sample_rate"] == 16000
    assert engine.calls[0]["language"] == "zh"
    assert len(engine.calls[0]["samples"]) == 3200
    local_stt.clear_cache()


def test_transcribe_requires_installed_model_and_valid_wav(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(local_stt, "installed", lambda _spec: False)
    with pytest.raises(local_stt.LocalSttError, match="未下载"):
        local_stt.transcribe("whisper:small", make_wav())

    monkeypatch.setattr(local_stt, "installed", lambda _spec: True)
    with pytest.raises(local_stt.LocalSttError, match="WAV"):
        local_stt.transcribe("whisper:small", b"not-a-wav")

    stereo = io.BytesIO()
    with wave.open(stereo, "wb") as wav:
        wav.setnchannels(2)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\0" * 100)
    with pytest.raises(local_stt.LocalSttError, match="单声道"):
        local_stt.transcribe("whisper:small", stereo.getvalue())


def test_transcribe_skips_near_silence(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(local_stt, "installed", lambda _spec: True)
    monkeypatch.setattr(
        local_stt,
        "_load_engine",
        lambda _spec: pytest.fail("静音不应加载识别模型"),
    )
    assert local_stt.transcribe("whisper:small", make_wav(amplitude=0)) == ""
