"""Minimal, timeout-bounded UCI client for the Pikafish engine."""

from __future__ import annotations

import contextlib
import queue
import re
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

DEFAULT_READ_TIMEOUT = 55.0
DEFAULT_STARTUP_TIMEOUT = 30.0
STOP_GRACE_SECONDS = 2.0
_INTEGER = re.compile(r"-?[0-9]+\Z")
_STDERR_LINES = 20


@dataclass(frozen=True)
class Score:
    """Engine score from the side-to-move perspective."""

    type: str
    value: int

    def as_dict(self) -> dict[str, object]:
        return {"type": self.type, "value": self.value}


@dataclass
class Info:
    """Latest ``info`` payload for one MultiPV line."""

    multipv: int = 1
    depth: int | None = None
    seldepth: int | None = None
    score: Score | None = None
    nodes: int | None = None
    nps: int | None = None
    time_ms: int | None = None
    pv: list[str] = field(default_factory=list)

    def empty(self) -> bool:
        return (
            self.depth is None
            and self.seldepth is None
            and self.score is None
            and self.nodes is None
            and self.nps is None
            and self.time_ms is None
            and not self.pv
        )


@dataclass
class Analysis:
    """Result of one ``go`` command."""

    bestmove: str
    ponder: str | None
    infos: dict[int, Info]
    name: str | None

    def best_info(self) -> Info | None:
        for key in sorted(self.infos):
            info = self.infos[key]
            if info.score is not None:
                return info
        return None


def _integer(tokens: list[str], index: int) -> tuple[int | None, int]:
    if index >= len(tokens) or not _INTEGER.fullmatch(tokens[index]):
        return None, index + 1
    return int(tokens[index]), index + 1


def _score(tokens: list[str], index: int) -> tuple[Score | None, int]:
    if index >= len(tokens):
        return None, index
    kind = tokens[index]
    if kind not in {"cp", "mate"}:
        return None, index + 1
    value, following = _integer(tokens, index + 1)
    if value is None:
        return None, following
    return Score(type=kind, value=value), following


def parse_info(line: str) -> Info | None:
    """Parse one UCI ``info`` line; return ``None`` for non-info/string lines."""
    tokens = line.split()
    if len(tokens) < 2 or tokens[0] != "info" or tokens[1] == "string":
        return None
    info = Info()
    index = 1
    while index < len(tokens):
        key = tokens[index]
        if key == "pv":
            info.pv = tokens[index + 1 :]
            break
        if key in {"depth", "seldepth", "multipv", "nodes", "nps", "time"}:
            value, index = _integer(tokens, index + 1)
            if value is not None:
                if key == "time":
                    info.time_ms = value
                elif key == "multipv":
                    if value >= 1:
                        info.multipv = value
                else:
                    setattr(info, key, value)
            continue
        if key == "score":
            info.score, index = _score(tokens, index + 1)
            continue
        index += 1
    return info


class UciEngine:
    """Owns one engine subprocess; all reads use a monotonic deadline."""

    def __init__(
        self,
        engine_path: Path | str,
        eval_file: Path | str | None = None,
        *,
        threads: int = 2,
        hash_mb: int = 64,
        multipv: int = 3,
        read_timeout: float = DEFAULT_READ_TIMEOUT,
        startup_timeout: float = DEFAULT_STARTUP_TIMEOUT,
    ) -> None:
        self._engine_path = Path(engine_path)
        self._eval_file = Path(eval_file) if eval_file is not None else None
        self._options = {"Threads": threads, "Hash": hash_mb, "MultiPV": multipv}
        self._read_timeout = read_timeout
        self._startup_timeout = startup_timeout
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._lines: queue.Queue[str | None] | None = None
        self._reader: threading.Thread | None = None
        self._stderr: deque[str] = deque(maxlen=_STDERR_LINES)
        self._engine_name: str | None = None

    # -- lifecycle ---------------------------------------------------------
    def _spawn(self) -> None:
        if not self._engine_path.is_file():
            raise ValueError(f"engine not found: {self._engine_path}")
        command = (
            [sys.executable, str(self._engine_path)]
            if self._engine_path.suffix == ".py"
            else [str(self._engine_path)]
        )
        self._process = subprocess.Popen(
            command,
            cwd=str(self._engine_path.parent),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        self._lines = queue.Queue()
        self._reader = threading.Thread(
            target=self._read_stdout,
            args=(self._process, self._lines),
            name="uci-reader",
            daemon=True,
        )
        self._reader.start()
        assert self._process.stderr is not None
        threading.Thread(
            target=self._read_stderr,
            args=(self._process.stderr,),
            name="uci-stderr",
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
        tail = " | ".join(line for line in self._stderr if line)
        return f"engine process exited{': ' + tail if tail else ''}"

    def _send(self, command: str) -> None:
        process = self._process
        if process is None or process.poll() is not None or process.stdin is None:
            raise RuntimeError(self._death_message())
        try:
            process.stdin.write(command + "\n")
            process.stdin.flush()
        except OSError as exc:
            raise RuntimeError(f"engine process is not writable: {exc}") from exc

    def _read_line(self, deadline: float, waiting_for: str) -> str:
        lines = self._lines
        if lines is None:
            raise RuntimeError("engine is not running")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"engine timed out waiting for {waiting_for}")
        try:
            line = lines.get(timeout=remaining)
        except queue.Empty:
            raise TimeoutError(f"engine timed out waiting for {waiting_for}") from None
        if line is None:
            raise RuntimeError(self._death_message())
        return line.strip()

    def _reset_process(self) -> None:
        process = self._process
        self._process = None
        self._lines = None
        reader = self._reader
        self._reader = None
        if process is None:
            return
        if process.stdin is not None:
            with contextlib.suppress(OSError, ValueError):
                process.stdin.close()
        if process.stdout is not None:
            with contextlib.suppress(OSError, ValueError):
                process.stdout.close()
        if process.stderr is not None:
            with contextlib.suppress(OSError, ValueError):
                process.stderr.close()
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            process.wait(timeout=1)
        if reader is not None:
            reader.join(timeout=1)

    def close(self) -> None:
        """Idempotent shutdown: quit, then terminate, then kill."""
        with self._lock:
            process = self._process
            if process is None:
                return
            try:
                if process.poll() is None and process.stdin is not None:
                    with contextlib.suppress(OSError, ValueError):
                        process.stdin.write("quit\n")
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

    # -- UCI handshake -----------------------------------------------------
    def _ensure_started(self) -> None:
        process = self._process
        if process is not None and process.poll() is None:
            return
        self._reset_process()
        deadline = time.monotonic() + self._startup_timeout
        try:
            self._spawn()
            self._send("uci")
            while True:
                line = self._read_line(deadline, "uciok")
                if line.startswith("id name "):
                    self._engine_name = (
                        line[len("id name ") :].strip() or self._engine_name
                    )
                elif line == "uciok":
                    break
            self._write_options()
            self._send("isready")
            while self._read_line(deadline, "readyok") != "readyok":
                pass
        except TimeoutError:
            self.close()
            raise
        except BaseException:
            self.close()
            raise

    def _write_options(self) -> None:
        options = dict(self._options)
        if self._eval_file is not None:
            eval_path = self._eval_file.resolve()
            if not eval_path.is_file():
                raise ValueError(f"missing NNUE file: {eval_path}")
            options = {"EvalFile": str(eval_path), **options}
        for name, value in options.items():
            self._send(f"setoption name {name} value {value}")
        self._options.update(options)

    def _set_option(self, name: str, value: int) -> None:
        if self._options.get(name) == value:
            return
        self._send(f"setoption name {name} value {value}")
        self._options[name] = value
        deadline = time.monotonic() + self._startup_timeout
        self._send("isready")
        while self._read_line(deadline, "readyok") != "readyok":
            pass

    # -- search ------------------------------------------------------------
    def _collect(
        self, deadline: float, infos: dict[int, Info]
    ) -> tuple[str, str | None]:
        while True:
            line = self._read_line(deadline, "bestmove")
            if line.startswith("bestmove"):
                tokens = line.split()
                move = tokens[1] if len(tokens) > 1 else ""
                ponder = (
                    tokens[3] if len(tokens) > 3 and tokens[2] == "ponder" else None
                )
                return move, ponder
            info = parse_info(line)
            if info is None or info.empty():
                continue
            current = infos.get(info.multipv)
            if current is None:
                current = Info(multipv=info.multipv)
                infos[info.multipv] = current
            for name in ("depth", "seldepth", "score", "nodes", "nps", "time_ms"):
                value = getattr(info, name)
                if value is not None:
                    setattr(current, name, value)
            if info.pv:
                current.pv = info.pv

    def analyze(
        self,
        fen: str,
        *,
        depth: int = 16,
        movetime_ms: int = 0,
        multipv: int | None = None,
        threads: int | None = None,
        hash_mb: int | None = None,
    ) -> Analysis:
        """Run ``position fen`` + ``go``; a dead engine is discarded so the next call respawns it.

        An impossible position (kings facing, side not to move in check, ...) makes Pikafish
        exit. The process may still look alive for a moment, so without this reset the very next
        request would write into a closing pipe and fail too.
        """
        with self._lock:
            try:
                return self._analyze(
                    fen,
                    depth=depth,
                    movetime_ms=movetime_ms,
                    multipv=multipv,
                    threads=threads,
                    hash_mb=hash_mb,
                )
            except (RuntimeError, OSError):
                self._reset_process()
                raise

    def _analyze(
        self,
        fen: str,
        *,
        depth: int = 16,
        movetime_ms: int = 0,
        multipv: int | None = None,
        threads: int | None = None,
        hash_mb: int | None = None,
    ) -> Analysis:
        """Run ``position fen`` + ``go`` and return one search result."""
        with self._lock:
            self._ensure_started()
            for name, value in (
                ("Threads", threads),
                ("Hash", hash_mb),
                ("MultiPV", multipv),
            ):
                if value is not None:
                    self._set_option(name, value)
            self._send(f"position fen {fen}")
            command = (
                f"go movetime {movetime_ms}" if movetime_ms > 0 else f"go depth {depth}"
            )
            self._send(command)
            deadline = time.monotonic() + self._read_timeout
            infos: dict[int, Info] = {}
            try:
                bestmove, ponder = self._collect(deadline, infos)
            except TimeoutError:
                with contextlib.suppress(RuntimeError):
                    self._send("stop")
                try:
                    bestmove, ponder = self._collect(
                        deadline + STOP_GRACE_SECONDS, infos
                    )
                except TimeoutError:
                    self.close()
                    raise TimeoutError("engine search timed out") from None
            return Analysis(
                bestmove=bestmove, ponder=ponder, infos=infos, name=self._engine_name
            )
