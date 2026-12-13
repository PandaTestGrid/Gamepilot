"""Pikafish local inference surface used by the NDJSON worker."""

from __future__ import annotations

import sys
import threading
from pathlib import Path
from typing import Any

from .fen import parse_fen
from .uci import UciEngine

MODEL_ID = "pikafish-uci"
#: 组件包内引擎名：Windows 带 .exe，macOS/Linux 用无后缀的 Mach-O / ELF。
ENGINE_FILE = "pikafish.exe" if sys.platform == "win32" else "pikafish"
EVAL_FILE = "pikafish.nnue"
DEFAULT_READ_TIMEOUT = 55.0
DEFAULT_STARTUP_TIMEOUT = 30.0

FIELDS = ("fen", "depth", "multipv", "threads", "hash_mb", "movetime_ms")
DEFAULTS = {"depth": 16, "multipv": 3, "threads": 2, "hash_mb": 64, "movetime_ms": 0}
LIMITS = {
    "depth": (4, 40),
    "multipv": (1, 8),
    "threads": (1, 8),
    "hash_mb": (16, 512),
    "movetime_ms": (0, 30000),
}


def _integer(request: dict[str, Any], name: str) -> int:
    if name not in request:
        return DEFAULTS[name]
    value = request[name]
    if type(value) is not int:
        raise ValueError(f"{name} must be an integer")
    low, high = LIMITS[name]
    if not low <= value <= high:
        raise ValueError(f"{name} must be between {low} and {high}")
    return value


def _validate_input(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("input must be an object")  # noqa: TRY004 - protocol maps both to expected errors
    unknown = set(payload) - set(FIELDS)
    if unknown:
        raise ValueError(f"unknown input field: {min(unknown)}")
    if "fen" not in payload:
        raise ValueError("input.fen is required")
    position = parse_fen(payload["fen"])
    return {
        "fen": position.fen,
        "depth": _integer(payload, "depth"),
        "multipv": _integer(payload, "multipv"),
        "threads": _integer(payload, "threads"),
        "hash_mb": _integer(payload, "hash_mb"),
        "movetime_ms": _integer(payload, "movetime_ms"),
    }


class Runtime:
    """Lazily started, serialized Pikafish UCI runtime."""

    def __init__(
        self,
        engine_dir: Path | str,
        engine_path: Path | str | None = None,
        *,
        read_timeout: float = DEFAULT_READ_TIMEOUT,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT,
    ) -> None:
        self._engine_dir = Path(engine_dir)
        self._engine_path = (
            Path(engine_path)
            if engine_path is not None
            else self._engine_dir / ENGINE_FILE
        )
        self._eval_file = (
            None if self._engine_path.suffix == ".py" else self._engine_dir / EVAL_FILE
        )
        self._read_timeout = read_timeout
        self._startup_timeout = startup_timeout
        self._lock = threading.Lock()
        self._engine: UciEngine | None = None

    def _engine_instance(self) -> UciEngine:
        if self._engine is None:
            self._engine = UciEngine(
                self._engine_path,
                self._eval_file,
                read_timeout=self._read_timeout,
                startup_timeout=self._startup_timeout,
            )
        return self._engine

    def close(self) -> None:
        """Idempotent shutdown of the underlying engine (if any)."""
        with self._lock:
            if self._engine is not None:
                self._engine.close()
                self._engine = None

    def infer(self, model: Any, payload: Any) -> dict[str, Any]:
        """Analyze one position; returns the worker response result object."""
        if model != MODEL_ID:
            raise ValueError(f"unsupported model; expected {MODEL_ID}")
        request = _validate_input(payload)
        with self._lock:
            analysis = self._engine_instance().analyze(
                request["fen"],
                depth=request["depth"],
                movetime_ms=request["movetime_ms"],
                multipv=request["multipv"],
                threads=request["threads"],
                hash_mb=request["hash_mb"],
            )
        best = analysis.best_info()
        if best is None or best.score is None:
            raise RuntimeError("engine returned no analysis")
        if not analysis.bestmove or analysis.bestmove == "(none)":
            raise ValueError("engine returned no best move")
        lines = [
            {
                "multipv": info.multipv,
                "depth": info.depth if info.depth is not None else 0,
                "seldepth": info.seldepth if info.seldepth is not None else 0,
                "score": info.score.as_dict() if info.score is not None else None,
                "pv": list(info.pv),
            }
            for _, info in sorted(analysis.infos.items())
            if info.score is not None
        ]
        result: dict[str, Any] = {
            "fen": request["fen"],
            "bestMove": analysis.bestmove,
            "depth": best.depth if best.depth is not None else 0,
            "seldepth": best.seldepth if best.seldepth is not None else 0,
            "nodes": best.nodes if best.nodes is not None else 0,
            "nps": best.nps if best.nps is not None else 0,
            "timeMs": best.time_ms if best.time_ms is not None else 0,
            "score": best.score.as_dict(),
            "lines": lines,
            "engine": {"name": analysis.name or "Pikafish"},
        }
        if analysis.ponder:
            result["ponder"] = analysis.ponder
        return result
