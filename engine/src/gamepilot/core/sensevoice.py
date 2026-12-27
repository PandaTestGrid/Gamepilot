"""Offline SenseVoiceSmall INT8 recognition with a separate Silero speech detector."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np
import sherpa_onnx as sherpa  # type: ignore[import-untyped]

RATE = 16_000
LANGUAGES = {"auto", "zh", "en", "ja", "ko", "yue"}


class SenseVoiceEngine:
    """Single cached model instance; local_stt serializes access to its stateful VAD."""

    def __init__(self, folder: Path, language: str = "") -> None:
        self.folder = folder
        config = sherpa.VadModelConfig()
        config.sample_rate = RATE
        config.silero_vad.model = str(folder / "silero_vad.onnx")
        config.silero_vad.min_speech_duration = 0.12
        config.silero_vad.min_silence_duration = 0.5
        config.silero_vad.max_speech_duration = 20
        if not config.validate():
            raise ValueError("Silero VAD 模型不可用")
        self._window = config.silero_vad.window_size
        self._vad = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=30)
        self._load_recognizer(language or "auto")

    def _load_recognizer(self, language: str) -> None:
        if language not in LANGUAGES:
            raise ValueError("SenseVoice 支持 auto、zh、en、ja、ko、yue")
        self._recognizer = sherpa.OfflineRecognizer.from_sense_voice(
            model=str(self.folder / "model.int8.onnx"),
            tokens=str(self.folder / "tokens.txt"),
            num_threads=min(4, os.cpu_count() or 1),
            provider="cpu",
            language=language,
            use_itn=True,
        )
        self._language = language

    def recognize(self, samples: Any, *, sample_rate: int, language: str = "") -> str:
        if sample_rate != RATE:
            raise ValueError("SenseVoice 需要 16 kHz 音频")
        if self._language != (language or "auto"):
            self._load_recognizer(language or "auto")
        vad = self._vad
        vad.reset()
        texts: list[str] = []

        def drain() -> None:
            while not vad.empty():
                stream = self._recognizer.create_stream()
                stream.accept_waveform(RATE, vad.front.samples)
                vad.pop()
                self._recognizer.decode_stream(stream)
                text = stream.result.text.strip()
                if text:
                    texts.append(text)

        # Feed complete windows, including the last fraction of an utterance.
        padded = np.pad(samples, (0, -len(samples) % self._window))
        for start in range(0, len(padded), self._window):
            vad.accept_waveform(padded[start : start + self._window])
            if not vad.empty():
                drain()
        vad.flush()
        drain()
        return " ".join(texts)
