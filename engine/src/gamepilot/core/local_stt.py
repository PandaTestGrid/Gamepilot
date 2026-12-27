"""本地 SenseVoiceSmall INT8 语音识别：固定模型版本、下载校验和 CPU 转写。"""

from __future__ import annotations

import hashlib
import importlib.util
import io
import logging
import os
import tempfile
import threading
import wave
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import requests

from ..config import config_dir

logger = logging.getLogger("gamepilot.core.local_stt")

MODELS_ROOT_ENV = "GAMEPILOT_STT_MODELS_DIR"
HF_ENDPOINT_ENV = "GAMEPILOT_HF_ENDPOINT"
DEFAULT_HF_ENDPOINT = "https://huggingface.co"
CHUNK = 1024 * 1024
SAMPLE_RATE = 16_000
DEFAULT_SPEC = "sensevoice:int8"
LEGACY_SPECS = frozenset({"whisper:small", "whisper:turbo"})
SPEECH_DBFS = -50.0
MIN_SPEECH_MS = 150.0


class LocalSttError(RuntimeError):
    """本地语音不可用、下载失败或识别失败。"""


@dataclass(frozen=True)
class LocalModel:
    folder: str
    repo: str
    revision: str
    files: dict[str, tuple[str, int, str]]  # 本地文件名: (仓库内路径, 字节数, sha256)
    # 每个文件可以来自不同的固定版本，例如 Silero VAD。
    sources: dict[str, tuple[str, str]] | None = None

    @property
    def size_bytes(self) -> int:
        return sum(size for _, size, _ in self.files.values())


LOCAL_MODELS: dict[str, LocalModel] = {
    DEFAULT_SPEC: LocalModel(
        folder="sensevoice-small-int8",
        repo="csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17",
        revision="2365baeacb507f821a0c8120fcee3d484dba7a07",
        files={
            "model.int8.onnx": (
                "model.int8.onnx", 239233841, "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51"
            ),
            "tokens.txt": (
                "tokens.txt", 315894, "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc"
            ),
            "silero_vad.onnx": (
                "silero_vad.onnx", 2204103, "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"
            ),
        },
        sources={"silero_vad.onnx": ("istupakov/silero-vad-onnx", "4eb445749f1adca3812a6a971e870c7d344d733d")},
    ),
}

_model_cache: dict[str, Any] = {}
_lock = threading.Lock()


def model_spec(value: str | None) -> str:
    spec = (value or "").strip() or DEFAULT_SPEC
    if spec in LEGACY_SPECS:
        return DEFAULT_SPEC
    if spec not in LOCAL_MODELS:
        raise LocalSttError(f"未知的本地语音模型：{spec}")
    return spec


def is_local_model(value: str | None) -> bool:
    name = (value or "").strip()
    return name in LOCAL_MODELS or name in LEGACY_SPECS


def models_root() -> Path:
    override = os.environ.get(MODELS_ROOT_ENV)
    if override:
        return Path(override).expanduser()
    return Path(config_dir()) / "models" / "stt"


def model_dir(spec: str) -> Path:
    return models_root() / LOCAL_MODELS[model_spec(spec)].folder


@lru_cache(maxsize=16)
def _digest(path: Path, _mtime: int, _ctime: int, _inode: int) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _verified(path: Path, size: int, expected: str) -> bool:
    try:
        stat = path.stat()
        return stat.st_size == size and _digest(path, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino) == expected
    except OSError:
        return False


def installed(spec: str) -> bool:
    folder = model_dir(spec)
    model = LOCAL_MODELS[model_spec(spec)]
    return all(
        _verified(folder / name, size, sha) for name, (_, size, sha) in model.files.items()
    )


def runtime_available() -> bool:
    return all(
        importlib.util.find_spec(module) is not None
        for module in ("numpy", "sherpa_onnx")
    )


def catalog() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for spec, model in LOCAL_MODELS.items():
        folder = model_dir(spec)
        downloaded = 0
        complete = True
        for name, (_, size, sha) in model.files.items():
            if _verified(folder / name, size, sha):
                downloaded += size
            else:
                complete = False
        out.append(
            {
                "spec": spec,
                "installed": complete,
                "sizeBytes": model.size_bytes,
                "downloadedBytes": downloaded,
            }
        )
    return out


def _endpoint() -> str:
    return (os.environ.get(HF_ENDPOINT_ENV) or DEFAULT_HF_ENDPOINT).rstrip("/")


def _download_url(model: LocalModel, remote: str) -> str:
    repo, revision = (model.sources or {}).get(remote, (model.repo, model.revision))
    return f"{_endpoint()}/{repo}/resolve/{revision}/{remote}"


def _iter_response(chunks: Iterable[bytes]) -> Iterable[bytes]:
    return chunks


def _save_stream(
    chunks: Iterable[bytes],
    target: Path,
    *,
    size: int,
    sha256: str,
    on_bytes: Callable[[int], None],
    folder: Path,
) -> None:
    digest = hashlib.sha256()
    got = 0
    fd, temp_name = tempfile.mkstemp(prefix=f"{target.name}.", suffix=".part", dir=folder)
    part = Path(temp_name)
    try:
        with os.fdopen(fd, "wb") as handle:
            for chunk in _iter_response(chunks):
                if not chunk:
                    continue
                got += len(chunk)
                if got > size:
                    raise LocalSttError(f"{target.name} 下载大小超过预期（{size} 字节）")
                handle.write(chunk)
                digest.update(chunk)
                on_bytes(got)
        if got != size:
            raise LocalSttError(f"{target.name} 下载不完整：期望 {size} 字节，实际 {got} 字节")
        if digest.hexdigest() != sha256:
            raise LocalSttError(f"{target.name} SHA-256 校验失败，已丢弃")
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


def install(
    spec: str,
    progress: Callable[[float], None] = lambda _value: None,
    *,
    http: Any = None,
) -> Path:
    """下载并校验模型文件；校验通过的文件才会出现在模型目录里。"""
    model = LOCAL_MODELS[model_spec(spec)]
    expected_spec = model_spec(spec)
    folder = model_dir(expected_spec)
    try:
        folder.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise LocalSttError(f"无法创建本地语音模型目录：{exc}") from exc
    client = http or requests
    total = model.size_bytes
    done = 0
    progress(0.0)
    try:
        for name, (remote, size, sha256) in model.files.items():
            target = folder / name
            if _verified(target, size, sha256):
                done += size
                progress(min(1.0, done / total))
                continue
            url = _download_url(model, remote)
            try:
                response = client.get(url, stream=True, timeout=(15, 60))
            except requests.RequestException as exc:
                raise LocalSttError(f"下载 {name} 失败：{exc}") from exc
            status = int(getattr(response, "status_code", 200) or 200)
            if status >= 400:
                with_closed = getattr(response, "close", None)
                if callable(with_closed):
                    with_closed()
                raise LocalSttError(f"下载 {name} 失败：HTTP {status}")
            try:
                def report(got: int, base: int = done) -> None:
                    progress(min(1.0, (base + got) / total))

                _save_stream(
                    response.iter_content(CHUNK),
                    target,
                    size=size,
                    sha256=sha256,
                    on_bytes=report,
                    folder=folder,
                )
            except requests.RequestException as exc:
                raise LocalSttError(f"下载 {name} 失败：{exc}") from exc
            finally:
                close = getattr(response, "close", None)
                if callable(close):
                    close()
            done += size
            progress(min(1.0, done / total))
    except OSError as exc:
        raise LocalSttError(f"保存本地语音模型失败：{exc}") from exc
    progress(1.0)
    return folder


def _decode_wav(audio: bytes) -> tuple[bytes, int]:
    try:
        with wave.open(io.BytesIO(audio), "rb") as wav:
            channels = wav.getnchannels()
            width = wav.getsampwidth()
            rate = wav.getframerate()
            frames = wav.readframes(wav.getnframes())
    except (wave.Error, EOFError) as exc:
        raise LocalSttError("本地识别只支持 WAV 音频") from exc
    if width != 2:
        raise LocalSttError("本地识别只支持 16-bit PCM WAV")
    if channels != 1:
        raise LocalSttError("本地识别只支持单声道 WAV")
    return frames, rate


def _load_engine(spec: str, language: str = "") -> Any:
    try:
        from .sensevoice import SenseVoiceEngine

        return SenseVoiceEngine(model_dir(spec), language)
    except ImportError as exc:
        raise LocalSttError("本地语音识别组件未安装（需要安装 local-stt 额外依赖）") from exc
    except Exception as exc:
        raise LocalSttError(f"加载本地语音模型失败：{exc}") from exc


def _language_code(value: str) -> str:
    return (value or "").strip().replace("_", "-").split("-")[0].lower()


def prepare(spec: str, language: str = "") -> Any:
    """Verify both model files and the vocabulary before initializing native inference."""
    normalized = model_spec(spec)
    if not installed(normalized):
        raise LocalSttError("本地语音模型未下载或校验失败，请在「设置 → 语音」下载")
    with _lock:
        if normalized not in _model_cache:
            _model_cache[normalized] = _load_engine(normalized, _language_code(language))
        return _model_cache[normalized]


def _has_speech(samples: Any, rate: int) -> bool:
    """粗 VAD：至少 150ms 的 30ms 窗口高于 -50 dBFS，静音直接跳过后续模型推理。"""
    import numpy as np

    window = max(1, int(rate * 0.03))
    active_ms = 0.0
    for start in range(0, samples.size, window):
        chunk = samples[start : start + window]
        if chunk.size == 0:
            continue
        rms = float(np.sqrt(np.mean(chunk * chunk)))
        if 20 * np.log10(max(rms, 1e-9)) > SPEECH_DBFS:
            active_ms += chunk.size / rate * 1000
            if active_ms >= MIN_SPEECH_MS:
                return True
    return False


def transcribe(spec: str, audio: bytes, *, language: str = "") -> str:
    """识别 16k/任意采样率的 16-bit 单声道 WAV；模型未下载或组件缺失时报明确错误。"""
    normalized = model_spec(spec)
    if not installed(normalized):
        raise LocalSttError(
            f"本地语音模型 {normalized} 未下载：到「设置 → 语音」下载后再试"
        )
    frames, rate = _decode_wav(audio)
    if not frames:
        return ""
    try:
        import numpy as np
    except ImportError as exc:
        raise LocalSttError("本地语音识别组件未安装（需要安装 local-stt 额外依赖）") from exc
    samples = np.frombuffer(frames[: len(frames) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
    if rate != SAMPLE_RATE and samples.size:
        converted_len = max(1, int(samples.size * SAMPLE_RATE / rate))
        source_at = np.arange(converted_len) * rate / SAMPLE_RATE
        samples = np.interp(source_at, np.arange(samples.size), samples).astype(np.float32)
    if samples.size < SAMPLE_RATE // 10:
        return ""
    if not _has_speech(samples, SAMPLE_RATE):
        return ""
    engine = prepare(normalized, language)
    with _lock:
        options: dict[str, Any] = {}
        code = _language_code(language)
        if code:
            options["language"] = code
        try:
            text = engine.recognize(samples, sample_rate=SAMPLE_RATE, **options)
        except Exception as exc:
            raise LocalSttError(f"本地语音识别失败：{exc}") from exc
    return str(text).strip()


def clear_cache() -> None:
    with _lock:
        _model_cache.clear()
