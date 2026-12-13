"""Reusable bounded NDJSON subprocess transport. Never imports model runtimes."""

from __future__ import annotations

import contextlib
import json
import os
import queue
import signal
import subprocess
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

from .process_tree import ProcessTree

MAX_MESSAGE_BYTES = 1024 * 1024


class Worker:
    def __init__(self, package: Path, manifest: dict[str, Any]):
        self._lock = threading.Lock()
        self._closed = False
        self._counter = 0
        self._stderr: deque[bytes] = deque(maxlen=16)
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTHON")}
        env["PYTHONNOUSERSITE"] = "1"
        self.process = subprocess.Popen(
            [str((package / manifest["python"]).resolve()), "-B", "-u", str((package / manifest["entry"]).resolve())],
            cwd=package,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP | 0x00000004) if os.name == "nt" else 0,
            start_new_session=os.name != "nt",
        )
        try:
            self._tree = ProcessTree(self.process)
        except BaseException:
            self.process.kill()
            self.process.wait(timeout=10)
            for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                if stream is not None:
                    stream.close()
            raise
        self._drain = threading.Thread(target=self._drain_stderr, name="model-stderr", daemon=True)
        self._drain.start()
        self._watcher = threading.Thread(target=self._watch_exit, name="model-exit", daemon=True)
        self._watcher.start()

    def _watch_exit(self) -> None:
        self.process.wait()
        # Also reap descendants when a worker dies while idle, not just on request failure.
        with self._lock:
            self._tree.close()
            if os.name != "nt":
                # 进程组可能已被父进程回收或组号失效；只做尽力清理。
                with contextlib.suppress(ProcessLookupError, PermissionError):
                    os.killpg(self.process.pid, signal.SIGKILL)

    @property
    def running(self) -> bool:
        return not self._closed and self.process.poll() is None

    def _drain_stderr(self) -> None:
        assert self.process.stderr is not None
        with contextlib.suppress(OSError, ValueError):
            while chunk := self.process.stderr.read(4096):
                self._stderr.append(chunk)

    def stop(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._tree.close()
            if os.name != "nt":
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(self.process.pid, signal.SIGKILL)
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait(timeout=10)
        self._drain.join(timeout=2)
        for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
            if stream is not None:
                with contextlib.suppress(OSError):
                    stream.close()

    def request(self, component: str, payload: Any, deadline: float, cancel_event: threading.Event | None) -> Any:
        self._counter += 1
        request_id = self._counter
        data = (
            json.dumps({"id": request_id, "model": component, "input": payload}, ensure_ascii=False, allow_nan=False)
            + "\n"
        ).encode("utf-8")
        if len(data) > MAX_MESSAGE_BYTES:
            raise ValueError("Model request exceeds 1 MiB")
        result: queue.Queue[Any] = queue.Queue(maxsize=1)

        def exchange() -> None:
            try:
                assert self.process.stdin is not None and self.process.stdout is not None
                self.process.stdin.write(data)
                self.process.stdin.flush()
                line = self.process.stdout.readline(MAX_MESSAGE_BYTES + 1)
                if not line:
                    raise RuntimeError("Model worker exited without a response")
                if len(line) > MAX_MESSAGE_BYTES or not line.endswith(b"\n"):
                    raise RuntimeError("Model response exceeds 1 MiB or is not NDJSON")
                response = json.loads(line.decode("utf-8"))
                if (
                    not isinstance(response, dict)
                    or type(response.get("id")) is not int
                    or response["id"] != request_id
                ):
                    raise RuntimeError("Invalid model response id")
                if set(response) == {"id", "error"} and isinstance(response["error"], str):
                    result.put((False, RuntimeError(response["error"])))
                    return
                if set(response) != {"id", "result"}:
                    raise RuntimeError("Invalid model response envelope")
                result.put((True, response["result"]))
            except Exception as exc:
                result.put((False, exc))

        io = threading.Thread(target=exchange, name="model-stdio", daemon=True)
        io.start()
        try:
            while True:
                if cancel_event is not None and cancel_event.is_set():
                    raise RuntimeError("Model inference cancelled")
                if self._closed:
                    raise RuntimeError("Model worker stopped")
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Model inference timed out")
                try:
                    ok, value = result.get(timeout=min(0.025, remaining))
                except queue.Empty:
                    continue
                if not ok:
                    raise value
                return value
        except BaseException:
            self.stop()
            raise
        finally:
            io.join(timeout=2)
