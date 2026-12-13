"""Timeout-bounded Piskvork/Yixin-protocol client for the Rapfi engine.

Protocol facts verified against Rapfi 0.43.01 (``coord_conversion_mode = "none"``):

* ``START 15`` answers ``OK``; ``ABOUT`` answers one ``name="Rapfi", version=...`` line.
* ``YXBOARD`` + ``x,y,1|2`` lines + ``DONE`` only loads the position; ``YXNBEST n`` then
  searches with ``n`` principal variations. (``BOARD`` would start a single-PV search itself.)
* Search progress arrives as ``MESSAGE`` lines. With ``n > 1`` each iteration prints
  ``(k) <eval> | <depth>-<seldepth> | <pv...>`` for every variation, then always
  ``Depth <d>-<sd> | Eval <eval> | Time <t> | <pv...>`` for the best one; the final line
  ``Speed <s> | Depth <d>-<sd> | Eval <eval> | Node <n> | Time <t>`` closes the search and is
  followed by the bare move ``x,y``. Trivial positions (empty board, a move that wins at once)
  produce the bare move only.
* ``<eval>`` is an integer, or ``+M<plies>`` / ``-M<plies>`` for forced wins/losses, always from
  the side to move.
"""

from __future__ import annotations

import contextlib
import os
import queue
import re
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

from .board import SIZE, Coord, parse_point_text

DEFAULT_STARTUP_TIMEOUT = 30.0
DEFAULT_SEARCH_GRACE = 5.0
STOP_GRACE_SECONDS = 2.0
SYNC_ATTEMPTS = 8
SYNC_WAIT = 0.4
_STDERR_LINES = 20
_MOVE = re.compile(r"(\d{1,2}),(\d{1,2})\Z")
_EVAL = re.compile(r"(?:(?P<cp>[+-]?\d+)|(?P<sign>[+-])M(?P<plies>\d+))\Z")
_PV_LINE = re.compile(r"\((?P<k>\d+)\)\s+(?P<eval>\S+)\s+\|\s+(?P<d>\d+)-(?P<sd>\d+)\s+\|\s*(?P<pv>.*)\Z")
_DEPTH = re.compile(r"Depth\s+(?P<d>\d+)-(?P<sd>\d+)\Z")
_TIME = re.compile(r"Time\s+(?P<v>\d+)(?P<u>ms|s|min|h)\Z")
_COUNT = re.compile(r"(?P<v>\d+)(?P<u>[KMGT]?)\Z")
_NAME = re.compile(r'name="(?P<name>[^"]*)"')
_TIME_UNITS = {"ms": 1, "s": 1000, "min": 60_000, "h": 3_600_000}
_COUNT_UNITS = {"": 1, "K": 1000, "M": 10**6, "G": 10**9, "T": 10**12}


class EngineError(RuntimeError):
    """The engine reported an error or broke the protocol."""


class EngineExited(EngineError):
    """The engine process ended (crash, illegal instruction, closed pipe)."""


@dataclass(frozen=True)
class Score:
    """Engine score from the side-to-move perspective; mate values count that side's moves."""

    type: str
    value: int

    def as_dict(self) -> dict[str, object]:
        return {"type": self.type, "value": self.value}

    def sort_key(self) -> int:
        if self.type == "mate":
            return 1_000_000 - self.value if self.value > 0 else -1_000_000 - self.value
        return self.value


@dataclass
class PvLine:
    """One principal variation: ``(k)`` rows, or the ``Depth`` row for the best one."""

    multipv: int
    depth: int
    seldepth: int
    score: Score
    pv: list[Coord] = field(default_factory=list)


@dataclass
class DepthInfo:
    line: PvLine
    time_ms: int | None


@dataclass
class Summary:
    nps: int | None
    depth: int
    seldepth: int
    score: Score | None
    nodes: int | None
    time_ms: int | None


@dataclass
class Analysis:
    """Everything one search produced; ``lines`` keeps the latest row per variation index."""

    best: Coord
    lines: dict[int, PvLine]
    head: DepthInfo | None
    summary: Summary | None
    name: str | None
    wall_ms: int


# -- parsing ----------------------------------------------------------------
def parse_eval(text: str) -> Score | None:
    """``374`` -> cp 374; ``+M5`` -> mate 3 (own moves); ``-M2`` -> mate -1."""
    match = _EVAL.fullmatch(text)
    if match is None:
        return None
    if match["cp"] is not None:
        return Score("cp", int(match["cp"]))
    plies = int(match["plies"])
    if match["sign"] == "+":
        return Score("mate", max(1, (plies + 1) // 2))
    return Score("mate", -max(1, plies // 2))


def parse_pv(text: str) -> list[Coord]:
    """Parse ``H9 I7 G9`` into coordinates, stopping at the first non-point token."""
    moves: list[Coord] = []
    for token in text.split():
        point = parse_point_text(token)
        if point is None:
            break
        moves.append(point)
    return moves


def _time_ms(text: str) -> int | None:
    match = _TIME.fullmatch(text)
    return int(match["v"]) * _TIME_UNITS[match["u"]] if match else None


def _count(text: str) -> int | None:
    match = _COUNT.fullmatch(text)
    return int(match["v"]) * _COUNT_UNITS[match["u"]] if match else None


def parse_message(line: str) -> PvLine | DepthInfo | Summary | None:
    """Parse one engine line; ``None`` for anything that is not search progress."""
    text = line.strip()
    if not text.startswith("MESSAGE "):
        return None
    body = text[len("MESSAGE ") :].strip()
    row = _PV_LINE.fullmatch(body)
    if row is not None:
        score = parse_eval(row["eval"])
        if score is None:
            return None
        return PvLine(
            int(row["k"]), int(row["d"]), int(row["sd"]), score, parse_pv(row["pv"])
        )
    fields = [part.strip() for part in body.split("|")]
    if fields[0].startswith("Speed "):
        return _parse_summary(fields)
    if fields[0].startswith("Depth "):
        return _parse_depth(fields)
    return None


def _parse_depth(fields: list[str]) -> DepthInfo | None:
    depth = _DEPTH.fullmatch(fields[0])
    values = {
        key: rest
        for key, _, rest in (part.partition(" ") for part in fields[1:])
        if rest
    }
    score = parse_eval(values.get("Eval", ""))
    if depth is None or score is None:
        return None
    pv = parse_pv(fields[3]) if len(fields) > 3 and "Eval" in fields[1] else []
    line = PvLine(1, int(depth["d"]), int(depth["sd"]), score, pv)
    return DepthInfo(line, _time_ms(f"Time {values.get('Time', '')}"))


def _parse_summary(fields: list[str]) -> Summary | None:
    values = {
        key: rest
        for key, _, rest in (part.partition(" ") for part in fields)
        if rest
    }
    depth = _DEPTH.fullmatch(f"Depth {values.get('Depth', '')}")
    if depth is None:
        return None
    return Summary(
        nps=_count(values.get("Speed", "")),
        depth=int(depth["d"]),
        seldepth=int(depth["sd"]),
        score=parse_eval(values.get("Eval", "")),
        nodes=_count(values.get("Node", "")),
        time_ms=_time_ms(f"Time {values.get('Time', '')}"),
    )


def parse_move(line: str) -> Coord | None:
    """Parse the engine's final ``x,y`` answer."""
    match = _MOVE.fullmatch(line.strip())
    if match is None:
        return None
    x, y = int(match[1]), int(match[2])
    return (x, y) if x < SIZE and y < SIZE else None


# -- process driver ---------------------------------------------------------
class PiskvorkEngine:
    """Owns one Rapfi subprocess; every read has a monotonic deadline.

    ``variants`` are tried in order (AVX2 first, SSE as fallback). A variant that dies before
    it ever completed a search is dropped for the rest of the session.
    """

    def __init__(
        self,
        variants: list[Path],
        cwd: Path,
        *,
        search_grace: float = DEFAULT_SEARCH_GRACE,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT,
    ) -> None:
        if not variants:
            raise ValueError("no engine binary available")
        self._variants = list(variants)
        self._variant = 0
        self._confirmed = False
        self._cwd = Path(cwd)
        self._search_grace = search_grace
        self._startup_timeout = startup_timeout
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._lines: queue.Queue[str | None] | None = None
        self._reader: threading.Thread | None = None
        self._stderr: deque[str] = deque(maxlen=_STDERR_LINES)
        self._name: str | None = None

    @property
    def variant(self) -> Path:
        """Binary currently selected (or about to be started)."""
        return self._variants[self._variant]

    # -- lifecycle ---------------------------------------------------------
    def _spawn(self) -> None:
        path = self.variant
        if not path.is_file():
            raise ValueError(f"engine not found: {path}")
        command = [sys.executable, str(path)] if path.suffix == ".py" else [str(path)]
        cwd = self._cwd if self._cwd.is_dir() else path.parent
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        self._stderr.clear()
        self._process = subprocess.Popen(
            command,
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
            name="piskvork-reader",
            daemon=True,
        )
        self._reader.start()
        assert self._process.stderr is not None
        threading.Thread(
            target=self._read_stderr,
            args=(self._process.stderr,),
            name="piskvork-stderr",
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

    def _send(self, command: str) -> None:
        process = self._process
        if process is None or process.poll() is not None or process.stdin is None:
            raise EngineExited(self._death_message())
        try:
            process.stdin.write(command + "\n")
            process.stdin.flush()
        except (OSError, ValueError) as exc:
            raise EngineExited(f"engine process is not writable: {exc}") from exc

    def _read_line(self, deadline: float, waiting_for: str) -> str:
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
        text = line.strip()
        if text.startswith("ERROR"):
            raise EngineError(f"engine reported: {text}")
        return text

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
        """Idempotent shutdown: ``END``, then terminate, then kill."""
        with self._lock:
            process = self._process
            if process is None:
                return
            try:
                if process.poll() is None and process.stdin is not None:
                    with contextlib.suppress(OSError, ValueError):
                        process.stdin.write("END\n")
                        process.stdin.flush()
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
            self._send(f"START {SIZE}")
            while self._read_line(deadline, "OK") != "OK":
                pass
            self._sync(deadline)
        except BaseException:
            self.close()
            raise

    def _sync(self, deadline: float) -> None:
        """Round-trip ``ABOUT``.

        Rapfi drops commands that arrive in the instant between printing its move and clearing
        its "thinking" flag, so an unanswered ``ABOUT`` is simply sent again.
        """
        for _ in range(SYNC_ATTEMPTS):
            self._send("ABOUT")
            until = min(deadline, time.monotonic() + SYNC_WAIT)
            while True:
                try:
                    line = self._read_line(until, "ABOUT reply")
                except TimeoutError:
                    break
                match = _NAME.search(line)
                if match is not None:
                    self._name = match["name"] or self._name
                    return
        raise TimeoutError("engine timed out waiting for ABOUT reply")

    # -- search ------------------------------------------------------------
    def analyze(
        self,
        stones: list[tuple[int, int, int]],
        *,
        depth: int,
        multipv: int,
        timeout_ms: int,
    ) -> Analysis:
        """Load ``stones`` (owner 1 = side to move, 2 = opponent) and search.

        A dead engine is discarded and the analysis retried once (a variant that never completed
        a search is replaced by the next one first, e.g. AVX2 -> SSE); a timeout closes it.
        """
        with self._lock:
            restarts = 1
            while True:
                try:
                    return self._analyze(
                        stones, depth=depth, multipv=multipv, timeout_ms=timeout_ms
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
        stones: list[tuple[int, int, int]],
        *,
        depth: int,
        multipv: int,
        timeout_ms: int,
    ) -> Analysis:
        started = time.monotonic()
        self._ensure_started()
        deadline = started + timeout_ms / 1000 + self._search_grace
        self._sync(deadline)
        searching = time.monotonic()
        self._send(f"START {SIZE}")
        while self._read_line(deadline, "OK") != "OK":
            pass
        self._send("INFO rule 0")
        self._send(f"INFO timeout_turn {timeout_ms}")
        self._send(f"INFO max_depth {depth}")
        self._send("YXBOARD")
        for x, y, owner in stones:
            self._send(f"{x},{y},{owner}")
        self._send("DONE")
        self._send(f"YXNBEST {multipv}")
        lines: dict[int, PvLine] = {}
        state: dict[str, object] = {}
        try:
            best = self._collect(deadline, lines, state)
        except TimeoutError:
            with contextlib.suppress(EngineExited):
                self._send("STOP")
            try:
                best = self._collect(deadline + STOP_GRACE_SECONDS, lines, state)
            except TimeoutError:
                self.close()
                raise TimeoutError("engine search timed out") from None
        self._confirmed = True
        head = state.get("head")
        summary = state.get("summary")
        return Analysis(
            best=best,
            lines=lines,
            head=head if isinstance(head, DepthInfo) else None,
            summary=summary if isinstance(summary, Summary) else None,
            name=self._name,
            wall_ms=int((time.monotonic() - searching) * 1000),
        )

    def _collect(
        self, deadline: float, lines: dict[int, PvLine], state: dict[str, object]
    ) -> Coord:
        while True:
            line = self._read_line(deadline, "best move")
            move = parse_move(line)
            if move is not None:
                return move
            event = parse_message(line)
            if isinstance(event, PvLine):
                lines[event.multipv] = event
            elif isinstance(event, DepthInfo):
                state["head"] = event
            elif isinstance(event, Summary):
                state["summary"] = event
