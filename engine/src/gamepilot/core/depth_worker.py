"""Persistent, low-priority depth subprocess; engine RPC never runs ORT itself.

Private JSONL protocol, one request at a time. A timed-out/broken worker is killed;
the next request starts a fresh process. stdout is reserved for protocol only.
"""
from __future__ import annotations

import atexit
import contextlib
import json
import os
import queue
import subprocess
import sys
import threading
from typing import Any

TIMEOUT_SECONDS = 15.0
# How long a second caller (e.g. the preview while a run is active) queues before "busy".
BUSY_WAIT_SECONDS = 3.0
MAX_IMAGE_CHARS = 12 * 1024 * 1024
MAX_LINE_CHARS = 16 * 1024 * 1024


class DepthBusyError(RuntimeError):
    """Transient: another caller holds the single depth worker. Callers may retry."""


class DepthWorker:
    """Serialize callers and bound the entire pipe exchange, including writes."""

    def __init__(self, timeout: float = TIMEOUT_SECONDS, busy_wait: float = BUSY_WAIT_SECONDS) -> None:
        self.timeout = timeout
        self.busy_wait = busy_wait
        self._lock = threading.Lock()
        self._process: subprocess.Popen[str] | None = None
        self._sequence = 0

    def _start(self) -> subprocess.Popen[str]:
        if self._process is None or self._process.poll() is not None:
            self._discard()
            flags = 0
            if os.name == "nt":
                flags = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS
            env = os.environ.copy()
            for variable in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
                env[variable] = "1"
            runtime_dir = env.get("GAMEPILOT_DEPTH_RUNTIME_DIR")
            if not runtime_dir:
                from ..config import config_dir

                bundled_runtime = os.path.join(config_dir(), "components", "depth-runtime")
                if os.path.isdir(os.path.join(bundled_runtime, "onnxruntime")):
                    runtime_dir = bundled_runtime
            if runtime_dir:
                runtime_dir = os.path.abspath(os.path.expanduser(runtime_dir))
                env["PYTHONPATH"] = runtime_dir + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
            self._process = subprocess.Popen(
                [sys.executable, "-m", "gamepilot.core.depth_worker"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=None,
                text=True,
                encoding="utf-8",
                bufsize=1,
                creationflags=flags,
                env=env,
            )
        return self._process

    def _discard(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        if process.poll() is None:
            # Windows venv python can launch a second interpreter. Kill the entire
            # owned worker tree, otherwise the real ORT process retains GPU memory.
            if os.name == "nt" and isinstance(getattr(process, "pid", None), int):
                subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=False)
            if process.poll() is None:
                process.kill()
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.wait(timeout=2)
        for stream in (process.stdin, process.stdout):
            if stream is not None:
                with contextlib.suppress(OSError):
                    stream.close()

    def close(self) -> None:
        with self._lock:
            self._discard()

    def estimate(self, image: str, model: str | None = None, max_width: int = 320,
                 input_size: int | None = None, backend: str = "cpu", output_format: str = "float32", avoidance: dict[str, Any] | None = None) -> dict[str, Any]:
        if avoidance is not None:
            from .depth_avoidance import validate_config

            avoidance = validate_config(avoidance)
        if not isinstance(output_format, str) or output_format not in ("float32", "png", "both"):
            raise ValueError("outputFormat 必须是 float32、png 或 both")
        if not isinstance(backend, str) or backend not in ("cpu", "gpu", "auto"):
            raise ValueError("backend 必须是 cpu、gpu 或 auto")
        if not isinstance(image, str) or len(image) > MAX_IMAGE_CHARS:
            raise ValueError("深度图片无效或超过 12MiB 编码上限")
        if not self._lock.acquire(timeout=min(self.timeout, self.busy_wait)):
            raise DepthBusyError("深度推理忙，请稍后重试")
        try:
            process = self._start()
            self._sequence += 1
            request_id = self._sequence
            payload = json.dumps({"id": request_id, "image": image, "model": model,
                                  "max_width": max_width, "input_size": input_size,
                                  **({"backend": backend} if backend != "cpu" else {}),
                                  **({"output_format": output_format} if output_format != "float32" else {}),
                                   **({"avoidance": avoidance} if avoidance is not None else {})}, ensure_ascii=True)
            replies: queue.Queue[str | Exception] = queue.Queue(maxsize=1)

            def exchange() -> None:
                try:
                    if process.stdin is None or process.stdout is None:
                        raise RuntimeError("深度进程管道不可用")
                    process.stdin.write(payload + "\n")
                    process.stdin.flush()
                    replies.put(process.stdout.readline(MAX_LINE_CHARS + 1))
                except Exception as error:
                    replies.put(error)

            threading.Thread(target=exchange, name="depth-worker-io", daemon=True).start()
            try:
                reply = replies.get(timeout=self.timeout)
                if isinstance(reply, Exception):
                    raise RuntimeError("深度进程通信失败") from reply
                if not reply.endswith("\n") or len(reply) > MAX_LINE_CHARS:
                    raise RuntimeError("深度进程响应无效或已退出")
                try:
                    data = json.loads(reply)
                except json.JSONDecodeError as error:
                    raise RuntimeError("深度进程返回非 JSON 数据") from error
                if not isinstance(data, dict) or data.get("id") != request_id:
                    raise RuntimeError("深度进程响应序号不符")
                if isinstance(data.get("result"), dict) and set(data) == {"id", "result"}:
                    return data["result"]
                if set(data) == {"id", "error", "kind"} and isinstance(data["error"], str):
                    if data["kind"] == "ValueError":
                        raise ValueError(data["error"])
                    raise RuntimeError(data["error"])
                raise RuntimeError("深度进程响应格式无效")
            except queue.Empty as error:
                self._discard()
                raise RuntimeError("深度推理超时（15 秒），工作进程已终止") from error
            except ValueError:
                # Valid worker validation errors do not poison its cached session.
                raise
            except Exception:
                self._discard()
                raise
        finally:
            self._lock.release()


_worker = DepthWorker()
atexit.register(_worker.close)


def estimate_isolated(image: str, model: str | None = None, max_width: int = 320,
                      input_size: int | None = None, backend: str = "cpu", output_format: str = "float32", avoidance: dict[str, Any] | None = None) -> dict[str, Any]:
    if avoidance is not None:
        from .depth_avoidance import validate_config

        avoidance = validate_config(avoidance)
    if not isinstance(output_format, str) or output_format not in ("float32", "png", "both"):
        raise ValueError("outputFormat 必须是 float32、png 或 both")
    if not isinstance(backend, str) or backend not in ("cpu", "gpu", "auto"):
        raise ValueError("backend 必须是 cpu、gpu 或 auto")
    return _worker.estimate(image, model=model, max_width=max_width, input_size=input_size,
                            **({"backend": backend} if backend != "cpu" else {}),
                            **({"output_format": output_format} if output_format != "float32" else {}),
                            **({"avoidance": avoidance} if avoidance is not None else {}))


def main() -> None:
    if os.name != "nt":
        with contextlib.suppress(OSError):
            os.nice(10)
    for line in sys.stdin:
        request_id = None
        try:
            if len(line) > MAX_LINE_CHARS:
                raise ValueError("深度请求过大")
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("深度请求必须是对象")
            request_id = request.get("id")
            image = request.get("image")
            if not isinstance(image, str) or len(image) > MAX_IMAGE_CHARS:
                raise ValueError("深度图片无效或过大")
            with contextlib.redirect_stdout(sys.stderr):
                from . import depth_estimate
                from .worker_ipc import limit_runtime_threads

                limit_runtime_threads()
                result = depth_estimate.estimate(image, model=request.get("model"),
                                                max_width=request.get("max_width", 320),
                                                input_size=request.get("input_size"),
                                                **({"backend": request["backend"]} if "backend" in request else {}),
                                                **({"output_format": request["output_format"]} if request.get("output_format", "float32") != "float32" else {}),
                                                **({"avoidance": request["avoidance"]} if request.get("avoidance") is not None else {}))
            response = {"id": request_id, "result": result}
        except Exception as error:
            response = {"id": request_id, "error": str(error), "kind": type(error).__name__}
        sys.stdout.write(json.dumps(response, ensure_ascii=True) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
