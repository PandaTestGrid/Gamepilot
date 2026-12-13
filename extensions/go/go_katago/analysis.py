"""Timeout-bounded client for the KataGo JSON analysis engine (``katago analysis``).

Protocol facts verified against KataGo 1.16.4 (Eigen backend):

* One JSON object per line on stdin; every query is answered by one JSON line on stdout that
  carries the query ``id``. ``{"action": "query_version"}`` is answered once the network has
  loaded, so it doubles as the startup handshake.
* Queries use ``initialStones`` (no move history, so no ko information), ``analyzeTurns: [0]``
  and ``overrideSettings`` with ``maxTime`` and ``reportAnalysisWinratesAs: "BLACK"``; then
  ``winrate``/``scoreLead`` are from Black's point of view whoever is to move.
* ``{"action": "terminate", "terminateId": <id>}`` is acknowledged with its own line and makes
  the running query answer with what it has so far.
* A rejected query gets ``{"error": ..., "field": ..., "id": ...}``. ``komi`` has to be an
  integer or a half-integer.
* ``moveInfos`` come with ``order`` (0 = engine's choice); ``move`` is a GTP vertex or ``pass``.
"""

from __future__ import annotations

import contextlib
import itertools
import json
import math
import os
import queue
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .board import PASS, Point, gtp_to_point, initial_stones

DEFAULT_STARTUP_TIMEOUT = 60.0
DEFAULT_SEARCH_GRACE = 5.0
STOP_GRACE_SECONDS = 3.0
MAX_PV = 8
_STDERR_LINES = 20


class EngineError(RuntimeError):
    """The engine reported an error or broke the protocol."""


class EngineExited(EngineError):
    """The engine process ended (crash, illegal instruction, closed pipe)."""


@dataclass(frozen=True)
class Candidate:
    """One ``moveInfos`` entry; ``winrate`` and ``score_lead`` are from Black's view."""

    move: Point | str
    visits: int
    winrate: float
    score_lead: float
    pv: list[Point | str] = field(default_factory=list)


@dataclass
class Analysis:
    candidates: list[Candidate]
    winrate: float
    score_lead: float
    visits: int
    wall_ms: int
    version: str | None


# -- query / response -------------------------------------------------------
def build_query(
    query_id: str,
    board: tuple[str, ...],
    side: str,
    *,
    komi: float,
    rules: str,
    visits: int,
    timeout_ms: int,
) -> dict[str, Any]:
    size = len(board)
    return {
        "id": query_id,
        "initialStones": initial_stones(board),
        "moves": [],
        "initialPlayer": "B" if side == "black" else "W",
        "rules": rules,
        "komi": komi,
        "boardXSize": size,
        "boardYSize": size,
        "maxVisits": visits,
        "analyzeTurns": [0],
        "includeOwnership": False,
        "includePolicy": False,
        "overrideSettings": {
            "maxTime": timeout_ms / 1000,
            "reportAnalysisWinratesAs": "BLACK",
        },
    }


def _number(value: Any, name: str) -> float:
    if type(value) not in (int, float) or not math.isfinite(value):
        raise EngineError(f"engine returned an invalid {name}")
    return float(value)


def _rate(value: Any, name: str) -> float:
    number = _number(value, name)
    if not -1e-6 <= number <= 1 + 1e-6:
        raise EngineError(f"engine returned an invalid {name}")
    return min(1.0, max(0.0, number))


def _count(value: Any, name: str) -> int:
    if type(value) is not int or value < 0:
        raise EngineError(f"engine returned an invalid {name}")
    return value


def _move(value: Any, board: tuple[str, ...], *, empty: bool) -> Point | str:
    try:
        move = gtp_to_point(value, len(board))
    except ValueError as exc:
        raise EngineError(f"engine returned an invalid move: {exc}") from exc
    if empty and move != PASS and board[move[1]][move[0]] != ".":
        raise EngineError("engine returned an occupied point")
    return move


def parse_response(
    response: dict[str, Any], board: tuple[str, ...]
) -> tuple[list[Candidate], float, float, int]:
    """Validate one analysis response: ``(candidates by order, winrate, scoreLead, visits)``."""
    root = response.get("rootInfo")
    infos = response.get("moveInfos")
    if not isinstance(root, dict) or not isinstance(infos, list):
        raise EngineError("engine response has no analysis")
    if not infos:
        raise EngineError("engine returned no moves")
    candidates: list[tuple[int, Candidate]] = []
    for index, info in enumerate(infos):
        if not isinstance(info, dict):
            raise EngineError("engine returned an invalid move entry")
        order = info.get("order", index)
        pv_raw = info.get("pv", [info.get("move")])
        if type(order) is not int or not isinstance(pv_raw, list):
            raise EngineError("engine returned an invalid move entry")
        move = _move(info.get("move"), board, empty=True)
        pv = [_move(item, board, empty=False) for item in pv_raw[:MAX_PV]]
        candidates.append(
            (
                order,
                Candidate(
                    move=move,
                    visits=_count(info.get("visits"), "visits"),
                    winrate=_rate(info.get("winrate"), "winrate"),
                    score_lead=_number(info.get("scoreLead"), "scoreLead"),
                    pv=pv or [move],
                ),
            )
        )
    candidates.sort(key=lambda item: item[0])
    return (
        [candidate for _, candidate in candidates],
        _rate(root.get("winrate"), "winrate"),
        _number(root.get("scoreLead"), "scoreLead"),
        _count(root.get("visits"), "visits"),
    )


# -- process driver ---------------------------------------------------------
class KataGoEngine:
    """Owns one ``katago analysis`` subprocess; every read has a monotonic deadline.

    ``variants`` are tried in order (AVX2 first, plain Eigen as fallback). A variant that dies
    before it ever completed a search is dropped for the rest of the session.
    """

    def __init__(
        self,
        variants: list[Path],
        cwd: Path,
        *,
        model: Path,
        config: Path,
        threads: int = 4,
        search_grace: float = DEFAULT_SEARCH_GRACE,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT,
    ) -> None:
        if not variants:
            raise ValueError("no engine binary available")
        self._variants = list(variants)
        self._variant = 0
        self._confirmed = False
        self._cwd = Path(cwd)
        self._model = Path(model)
        self._config = Path(config)
        self._threads = max(1, threads)
        self._search_grace = search_grace
        self._startup_timeout = startup_timeout
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._lines: queue.Queue[str | None] | None = None
        self._reader: threading.Thread | None = None
        self._stderr: deque[str] = deque(maxlen=_STDERR_LINES)
        self._ids = itertools.count(1)
        self._version: str | None = None

    @property
    def variant(self) -> Path:
        """Binary currently selected (or about to be started)."""
        return self._variants[self._variant]

    # -- lifecycle ---------------------------------------------------------
    def _command(self, path: Path) -> list[str]:
        threads = self._threads
        override = (
            f"numSearchThreadsPerAnalysisThread={threads},"
            f"numEigenThreadsPerModel={threads},nnMaxBatchSize={threads}"
        )
        args = [
            "analysis",
            "-config",
            str(self._config),
            "-model",
            str(self._model),
            "-override-config",
            override,
        ]
        if path.suffix == ".py":
            return [sys.executable, str(path), *args]
        return [str(path), *args]

    def _spawn(self) -> None:
        path = self.variant
        if not path.is_file():
            raise ValueError(f"engine not found: {path}")
        cwd = self._cwd if self._cwd.is_dir() else path.parent
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        self._stderr.clear()
        self._process = subprocess.Popen(
            self._command(path),
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=flags,
        )
        self._lines = queue.Queue()
        self._reader = threading.Thread(
            target=self._read_stdout,
            args=(self._process, self._lines),
            name="katago-reader",
            daemon=True,
        )
        self._reader.start()
        assert self._process.stderr is not None
        threading.Thread(
            target=self._read_stderr,
            args=(self._process.stderr,),
            name="katago-stderr",
            daemon=True,
        ).start()

    def _read_stdout(
        self, process: subprocess.Popen[str], lines: queue.Queue[str | None]
    ) -> None:
        assert process.stdout is not None
        try:
            with contextlib.suppress(OSError, ValueError):
                for line in process.stdout:
                    lines.put(line)
        finally:
            lines.put(None)

    def _read_stderr(self, stream) -> None:
        with contextlib.suppress(OSError, ValueError):
            for line in stream:
                self._stderr.append(line.rstrip())

    def _death_message(self) -> str:
        process = self._process
        code = process.poll() if process is not None else None
        tail = " | ".join(line for line in self._stderr if line)
        detail = f" (exit code {code})" if code is not None else ""
        return f"engine process exited{detail}{': ' + tail if tail else ''}"

    def _send(self, payload: dict[str, Any]) -> None:
        process = self._process
        if process is None or process.poll() is not None or process.stdin is None:
            raise EngineExited(self._death_message())
        try:
            process.stdin.write(json.dumps(payload, ensure_ascii=True) + "\n")
            process.stdin.flush()
        except (OSError, ValueError) as exc:
            raise EngineExited(f"engine process is not writable: {exc}") from exc

    def _read_message(self, deadline: float, waiting_for: str) -> dict[str, Any]:
        lines = self._lines
        if lines is None:
            raise EngineExited("engine is not running")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"engine timed out waiting for {waiting_for}")
        try:
            line = lines.get(timeout=remaining)
        except queue.Empty:
            raise TimeoutError(f"engine timed out waiting for {waiting_for}") from None
        if line is None:
            raise EngineExited(self._death_message())
        try:
            message = json.loads(line)
        except ValueError as exc:
            raise EngineError("engine sent invalid JSON") from exc
        if not isinstance(message, dict):
            raise EngineError("engine sent a non-object message")
        return message

    def _reset_process(self) -> None:
        process = self._process
        self._process = None
        self._lines = None
        reader = self._reader
        self._reader = None
        if process is None:
            return
        for stream in (process.stdin, process.stdout, process.stderr):
            if stream is not None:
                with contextlib.suppress(OSError, ValueError):
                    stream.close()
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            process.wait(timeout=1)
        if reader is not None:
            reader.join(timeout=1)

    def close(self) -> None:
        """Idempotent shutdown: close stdin, then terminate, then kill."""
        with self._lock:
            process = self._process
            if process is None:
                return
            try:
                if process.poll() is None and process.stdin is not None:
                    with contextlib.suppress(OSError, ValueError):
                        process.stdin.close()
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        process.wait(timeout=2)
                if process.poll() is None:
                    process.terminate()
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        process.wait(timeout=2)
                if process.poll() is None:
                    process.kill()
                    with contextlib.suppress(subprocess.TimeoutExpired):
                        process.wait(timeout=5)
            finally:
                self._reset_process()

    # -- handshake ---------------------------------------------------------
    def _ensure_started(self) -> None:
        process = self._process
        if process is not None and process.poll() is None:
            return
        self._reset_process()
        deadline = time.monotonic() + self._startup_timeout
        try:
            self._spawn()
            request_id = f"v{next(self._ids)}"
            self._send({"id": request_id, "action": "query_version"})
            while True:
                message = self._read_message(deadline, "engine start")
                if message.get("id") == request_id:
                    break
            if "error" in message:
                raise EngineError(f"engine reported: {message['error']}")
            version = message.get("version")
            self._version = version if isinstance(version, str) else None
        except BaseException:
            self.close()
            raise

    # -- search ------------------------------------------------------------
    def analyze(
        self,
        board: tuple[str, ...],
        side: str,
        *,
        komi: float,
        rules: str,
        visits: int,
        timeout_ms: int,
    ) -> Analysis:
        """Search ``board`` (stones only, ``side`` to move).

        A dead engine is discarded and the analysis retried once (a variant that never completed
        a search is replaced by the next one first, e.g. AVX2 -> Eigen); a stuck one is killed.
        """
        with self._lock:
            restarts = 1
            while True:
                try:
                    return self._analyze(
                        board,
                        side,
                        komi=komi,
                        rules=rules,
                        visits=visits,
                        timeout_ms=timeout_ms,
                    )
                except EngineExited as exc:
                    self._reset_process()
                    if not self._confirmed and self._variant + 1 < len(self._variants):
                        self._variant += 1
                    elif restarts > 0:
                        restarts -= 1
                    else:
                        raise EngineExited(str(exc)) from exc
                except (EngineError, OSError):
                    self._reset_process()
                    raise

    def _analyze(
        self,
        board: tuple[str, ...],
        side: str,
        *,
        komi: float,
        rules: str,
        visits: int,
        timeout_ms: int,
    ) -> Analysis:
        self._ensure_started()
        query_id = f"q{next(self._ids)}"
        started = time.monotonic()
        deadline = started + timeout_ms / 1000 + self._search_grace
        self._send(
            build_query(
                query_id,
                board,
                side,
                komi=komi,
                rules=rules,
                visits=visits,
                timeout_ms=timeout_ms,
            )
        )
        try:
            response = self._collect(query_id, deadline)
        except TimeoutError:
            with contextlib.suppress(EngineExited):
                self._send(
                    {
                        "id": f"s{next(self._ids)}",
                        "action": "terminate",
                        "terminateId": query_id,
                    }
                )
            try:
                response = self._collect(query_id, deadline + STOP_GRACE_SECONDS)
            except TimeoutError:
                self.close()
                raise TimeoutError("engine search timed out") from None
        wall_ms = int((time.monotonic() - started) * 1000)
        candidates, winrate, score_lead, root_visits = parse_response(response, board)
        self._confirmed = True
        return Analysis(
            candidates=candidates,
            winrate=winrate,
            score_lead=score_lead,
            visits=root_visits,
            wall_ms=wall_ms,
            version=self._version,
        )

    def _collect(self, query_id: str, deadline: float) -> dict[str, Any]:
        """Next message for ``query_id``; answers to earlier (terminated) queries are skipped."""
        while True:
            message = self._read_message(deadline, "analysis")
            if "error" in message and message.get("id") in (query_id, None):
                raise EngineError(f"engine reported: {message['error']}")
            if message.get("id") == query_id and not message.get("action"):
                return message


__all__ = [
    "Analysis",
    "Candidate",
    "EngineError",
    "EngineExited",
    "KataGoEngine",
    "build_query",
    "parse_response",
]
