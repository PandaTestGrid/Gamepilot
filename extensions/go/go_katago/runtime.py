"""KataGo local inference surface used by the NDJSON worker."""

from __future__ import annotations

import math
import os
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from .analysis import (
    DEFAULT_SEARCH_GRACE,
    DEFAULT_STARTUP_TIMEOUT,
    MAX_PV,
    Analysis,
    Candidate,
    KataGoEngine,
)
from .board import parse_board, parse_side, point_json

MODEL_ID = "katago-go"
ENGINE_VARIANTS = ("katago-avx2.exe", "katago-eigen.exe")
CONFIG_FILE = "analysis.cfg"
NETWORK_PATTERN = "*.bin.gz"
DEFAULT_NETWORK = "g170e-b15c192-s1672170752-d466197061"
RULES = ("chinese", "japanese")

FIELDS = ("board", "side", "komi", "rules", "visits", "multipv", "timeout_ms")
DEFAULTS = {"komi": 7.5, "rules": "chinese", "visits": 100, "multipv": 3, "timeout_ms": 5000}
LIMITS = {"visits": (1, 5000), "multipv": (1, 5), "timeout_ms": (500, 60000)}
KOMI_RANGE = (0, 15)


def default_threads() -> int:
    """Half the logical CPUs (the game keeps the rest), between 2 and 8."""
    return max(2, min(8, (os.cpu_count() or 4) // 2))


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


def _komi(request: dict[str, Any]) -> float:
    if "komi" not in request:
        return DEFAULTS["komi"]
    value = request["komi"]
    if type(value) not in (int, float):
        raise ValueError("komi must be a number")
    if not math.isfinite(value) or not KOMI_RANGE[0] <= value <= KOMI_RANGE[1]:
        raise ValueError("komi out of range")
    if value * 2 != int(value * 2):
        raise ValueError("komi must be a multiple of 0.5")
    return float(value)


def _validate_input(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("input must be an object")  # noqa: TRY004 - protocol maps both to expected errors
    unknown = set(payload) - set(FIELDS)
    if unknown:
        raise ValueError(f"unknown input field: {min(unknown)}")
    if "board" not in payload:
        raise ValueError("input.board is required")
    if "side" not in payload:
        raise ValueError("input.side is required")
    board = parse_board(payload["board"])
    side = parse_side(payload["side"])
    rules = payload.get("rules", DEFAULTS["rules"])
    if not isinstance(rules, str) or rules not in RULES:
        raise ValueError("unsupported rules")
    return {
        "board": board,
        "side": side,
        "komi": _komi(payload),
        "rules": rules,
        "visits": _integer(payload, "visits"),
        "multipv": _integer(payload, "multipv"),
        "timeout_ms": _integer(payload, "timeout_ms"),
    }


def _line_dict(rank: int, candidate: Candidate) -> dict[str, Any]:
    return {
        "multipv": rank,
        "move": point_json(candidate.move),
        "visits": candidate.visits,
        "winrate": candidate.winrate,
        "scoreLead": candidate.score_lead,
        "pv": [point_json(move) for move in candidate.pv[:MAX_PV]],
    }


class Runtime:
    """Lazily started, serialized KataGo runtime (one long-lived analysis process)."""

    def __init__(
        self,
        engine_dir: Path | str,
        engine_path: Path | str | Sequence[Path | str] | None = None,
        *,
        threads: int | None = None,
        search_grace: float = DEFAULT_SEARCH_GRACE,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT,
    ) -> None:
        self._engine_dir = Path(engine_dir)
        if engine_path is None:
            self._override: list[Path] | None = None
        elif isinstance(engine_path, (str, Path)):
            self._override = [Path(engine_path)]
        else:
            self._override = [Path(item) for item in engine_path]
        self._threads = threads if threads is not None else default_threads()
        self._search_grace = search_grace
        self._startup_timeout = startup_timeout
        self._lock = threading.Lock()
        self._engine: KataGoEngine | None = None
        self._network = DEFAULT_NETWORK

    def _network_file(self) -> Path:
        found = sorted(self._engine_dir.glob(NETWORK_PATTERN))
        if not found:
            if self._override is not None:
                return self._engine_dir / f"{DEFAULT_NETWORK}.bin.gz"
            raise ValueError(f"network not found: {self._engine_dir / NETWORK_PATTERN}")
        return found[0]

    def _variants(self) -> list[Path]:
        if self._override is not None:
            return self._override
        if not (self._engine_dir / CONFIG_FILE).is_file():
            raise ValueError(f"engine config not found: {self._engine_dir / CONFIG_FILE}")
        found = [
            self._engine_dir / name
            for name in ENGINE_VARIANTS
            if (self._engine_dir / name).is_file()
        ]
        if not found:
            raise ValueError(f"engine not found: {self._engine_dir / ENGINE_VARIANTS[0]}")
        return found

    def _engine_instance(self) -> KataGoEngine:
        if self._engine is None:
            variants = self._variants()
            model = self._network_file()
            self._network = model.name.removesuffix(".bin.gz")
            self._engine = KataGoEngine(
                variants,
                self._engine_dir,
                model=model,
                config=self._engine_dir / CONFIG_FILE,
                threads=self._threads,
                search_grace=self._search_grace,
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
        board: tuple[str, ...] = request["board"]
        with self._lock:
            analysis: Analysis = self._engine_instance().analyze(
                board,
                request["side"],
                komi=request["komi"],
                rules=request["rules"],
                visits=request["visits"],
                timeout_ms=request["timeout_ms"],
            )
        best = analysis.candidates[0]
        lines = analysis.candidates[: request["multipv"]]
        seconds = max(analysis.wall_ms, 1) / 1000
        return {
            "size": len(board),
            "board": list(board),
            "side": request["side"],
            "bestMove": point_json(best.move),
            "winrate": analysis.winrate,
            "scoreLead": analysis.score_lead,
            "visits": analysis.visits,
            "timeMs": analysis.wall_ms,
            "nps": int(analysis.visits / seconds),
            "lines": [_line_dict(rank, line) for rank, line in enumerate(lines, 1)],
            "engine": {"name": "KataGo", "network": self._network},
        }
