"""Rapfi local inference surface used by the NDJSON worker."""

from __future__ import annotations

import sys
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from .board import (
    SIDES,
    engine_stones,
    makes_five,
    parse_board,
    validate_position,
)
from .piskvork import (
    DEFAULT_SEARCH_GRACE,
    DEFAULT_STARTUP_TIMEOUT,
    Analysis,
    EngineError,
    PiskvorkEngine,
    PvLine,
    Score,
)

MODEL_ID = "rapfi-gomoku"
#: 组件包内引擎名：Windows 保留 AVX2/SSE 两个变体，macOS 用单一个 Mach-O。
if sys.platform == "win32":
    ENGINE_VARIANTS = ("pbrain-rapfi-windows-avx2.exe", "pbrain-rapfi-windows-sse.exe")
else:
    ENGINE_VARIANTS = ("pbrain-rapfi",)
CONFIG_FILE = "config.toml"
MAX_PV = 8

FIELDS = ("board", "side", "depth", "multipv", "timeout_ms", "rule")
DEFAULTS = {"depth": 16, "multipv": 3, "timeout_ms": 3000}
LIMITS = {"depth": (4, 40), "multipv": (1, 5), "timeout_ms": (500, 60000)}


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
    if "board" not in payload:
        raise ValueError("input.board is required")
    if "side" not in payload:
        raise ValueError("input.side is required")
    if payload.get("rule", "freestyle") != "freestyle":
        raise ValueError("unsupported rule")
    board = parse_board(payload["board"])
    side = payload["side"]
    if not isinstance(side, str) or side not in SIDES:
        raise ValueError("side must be black or white")
    validate_position(board, side)
    return {
        "board": board,
        "side": side,
        "depth": _integer(payload, "depth"),
        "multipv": _integer(payload, "multipv"),
        "timeout_ms": _integer(payload, "timeout_ms"),
    }


def _point(move: tuple[int, int]) -> dict[str, int]:
    return {"x": move[0], "y": move[1]}


def _line_dict(rank: int, line: PvLine) -> dict[str, Any]:
    return {
        "multipv": rank,
        "depth": line.depth,
        "seldepth": line.seldepth,
        "score": line.score.as_dict(),
        "pv": [_point(move) for move in line.pv[:MAX_PV]],
    }


def _ranked_lines(
    analysis: Analysis, board: tuple[str, ...], stone: str, multipv: int
) -> list[PvLine]:
    """Best line first (its first move is the engine's final answer), then the others by score."""
    best = analysis.best
    head = analysis.head.line if analysis.head is not None else None
    summary = analysis.summary
    first: PvLine | None = None
    if head is not None and head.pv[:1] == [best]:
        first = head
    else:
        for line in analysis.lines.values():
            if line.pv[:1] == [best]:
                first = line
                break
    if first is None:
        if summary is not None and summary.score is not None:
            score = summary.score
        elif head is not None:
            score = head.score
        elif makes_five(board, best[0], best[1], stone):
            score = Score("mate", 1)
        else:
            score = Score("cp", 0)
        depth = summary.depth if summary is not None else head.depth if head else 0
        seldepth = (
            summary.seldepth if summary is not None else head.seldepth if head else 0
        )
        first = PvLine(1, depth, seldepth, score, [best])
    others: dict[tuple[int, int], PvLine] = {}
    for _, line in sorted(analysis.lines.items()):
        if line.pv and line.pv[0] != best:
            others[line.pv[0]] = line
    ranked = sorted(others.values(), key=lambda line: -line.score.sort_key())
    return [first, *ranked][:multipv]


class Runtime:
    """Lazily started, serialized Rapfi runtime."""

    def __init__(
        self,
        engine_dir: Path | str,
        engine_path: Path | str | Sequence[Path | str] | None = None,
        *,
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
        self._search_grace = search_grace
        self._startup_timeout = startup_timeout
        self._lock = threading.Lock()
        self._engine: PiskvorkEngine | None = None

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

    def _engine_instance(self) -> PiskvorkEngine:
        if self._engine is None:
            self._engine = PiskvorkEngine(
                self._variants(),
                self._engine_dir,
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
        side: str = request["side"]
        with self._lock:
            analysis = self._engine_instance().analyze(
                engine_stones(board, side),
                depth=request["depth"],
                multipv=request["multipv"],
                timeout_ms=request["timeout_ms"],
            )
        best_x, best_y = analysis.best
        if board[best_y][best_x] != ".":
            raise EngineError("engine returned an occupied point")
        lines = _ranked_lines(analysis, board, SIDES[side], request["multipv"])
        head, summary = analysis.head, analysis.summary
        time_ms = (
            summary.time_ms
            if summary is not None and summary.time_ms is not None
            else head.time_ms
            if head is not None and head.time_ms is not None
            else analysis.wall_ms
        )
        return {
            "board": list(board),
            "side": side,
            "bestMove": _point(analysis.best),
            "depth": lines[0].depth,
            "seldepth": lines[0].seldepth,
            "nodes": summary.nodes if summary and summary.nodes is not None else 0,
            "nps": summary.nps if summary and summary.nps is not None else 0,
            "timeMs": time_ms,
            "score": lines[0].score.as_dict(),
            "lines": [_line_dict(rank, line) for rank, line in enumerate(lines, 1)],
            "engine": {"name": analysis.name or "Rapfi"},
        }
