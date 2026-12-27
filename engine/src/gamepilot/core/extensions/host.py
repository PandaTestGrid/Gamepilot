"""Per-extension runtime process and JSON-RPC session."""

from __future__ import annotations

import contextlib
import json
import logging
import os
import queue
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

from .errors import (
    INTERNAL_ERROR,
    NOT_ACTIVE,
    TIMEOUT,
    ExtensionError,
)

logger = logging.getLogger("gamepilot.extensions")

INITIALIZE_TIMEOUT = 15.0
DEFAULT_REQUEST_TIMEOUT = 60.0
MAX_MESSAGE_BYTES = 16 * 1024 * 1024
NOTIFY_QUEUE_SIZE = 256


class _Pending:
    __slots__ = ("error", "event", "result")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.result: Any = None
        self.error: dict[str, Any] | None = None


def _plugin_command(manifest: dict[str, Any], package_dir: Path) -> tuple[list[str], str]:
    runtime = manifest["runtime"]
    entry = (package_dir / runtime["entry"]).resolve()
    try:
        entry.relative_to(package_dir.resolve())
    except ValueError as exc:
        raise ExtensionError(INTERNAL_ERROR, "Extension entry escapes package") from exc
    if not entry.is_file():
        raise ExtensionError(INTERNAL_ERROR, f"Extension entry missing: {runtime['entry']}")
    args = [str(item) for item in runtime.get("args", [])]
    kind = runtime["type"]
    if kind == "python":
        if getattr(sys, "frozen", False):
            return [sys.executable, "--extension-host", str(entry), *args], str(entry)
        return [sys.executable, str(entry), *args], str(entry)
    if kind == "executable":
        return [str(entry), *args], str(entry)
    raise ExtensionError(INTERNAL_ERROR, f"Unsupported runtime: {kind}")


class ExtensionHost:
    def __init__(
        self,
        ident: str,
        manifest: dict[str, Any],
        package_dir: Path,
        data_dir: Path,
        log_dir: Path,
        api: Any,
        *,
        host_version: str,
    ) -> None:
        self.ident = ident
        self.manifest = manifest
        self.package_dir = package_dir
        self.data_dir = data_dir
        self.log_dir = log_dir
        self.api = api
        self.host_version = host_version
        self.status = "inactive"
        self.error: str | None = None
        self._process: subprocess.Popen[bytes] | None = None
        self._start_lock = threading.Lock()
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[int, _Pending] = {}
        self._next_id = 0
        self._subscriptions: set[str] = set()
        self._subscriptions_lock = threading.Lock()
        self._notify_queue: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=NOTIFY_QUEUE_SIZE)
        self._reader_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._notify_thread: threading.Thread | None = None
        self._log_file: Any = None
        self._stopping = False

    @property
    def alive(self) -> bool:
        process = self._process
        return process is not None and process.poll() is None

    def runtime_status(self) -> dict[str, Any]:
        result: dict[str, Any] = {"status": self.status}
        if self.error:
            result["error"] = self.error
        return result

    def start(self) -> None:
        with self._start_lock:
            if self.alive:
                return
            if self._process is not None:
                self.terminate()
            self._stopping = False
            self.status = "starting"
            self.error = None
            command, _ = _plugin_command(self.manifest, self.package_dir)
            env = os.environ.copy()
            runtime = self.manifest["runtime"]
            env["GAMEPILOT_EXTENSION_ID"] = self.ident
            env["GAMEPILOT_EXTENSION_VERSION"] = self.manifest["version"]
            env["GAMEPILOT_PACKAGE_DIR"] = str(self.package_dir)
            env["GAMEPILOT_DATA_DIR"] = str(self.data_dir)
            env["GAMEPILOT_LOG_DIR"] = str(self.log_dir)
            env["GAMEPILOT_HOST_VERSION"] = self.host_version
            env["PYTHONUNBUFFERED"] = "1"
            env["PYTHONIOENCODING"] = "utf-8"
            if runtime["type"] == "python":
                sdk_root = Path(__file__).resolve().parents[3]
                existing = env.get("PYTHONPATH", "")
                env["PYTHONPATH"] = str(sdk_root) + (os.pathsep + existing if existing else "")
            self.data_dir.mkdir(parents=True, exist_ok=True)
            self.log_dir.mkdir(parents=True, exist_ok=True)
            log_path = self.log_dir / "extension.log"
            self._log_file = log_path.open("ab")
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            try:
                process = subprocess.Popen(
                    command,
                    cwd=str(self.package_dir),
                    env=env,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    creationflags=creationflags,
                )
            except OSError as exc:
                self._log_file.close()
                self._log_file = None
                self.status = "error"
                self.error = f"扩展进程启动失败: {exc}"
                raise ExtensionError(INTERNAL_ERROR, self.error) from exc
            self._process = process
            self._reader_thread = threading.Thread(
                target=self._read_loop, name=f"extension-out-{self.ident}", daemon=True
            )
            self._stderr_thread = threading.Thread(
                target=self._read_stderr, args=(process,), name=f"extension-err-{self.ident}", daemon=True
            )
            self._notify_thread = threading.Thread(
                target=self._write_notifications, name=f"extension-notify-{self.ident}", daemon=True
            )
            self._reader_thread.start()
            self._stderr_thread.start()
            self._notify_thread.start()
            try:
                self.request(
                    "lifecycle/initialize",
                    {
                        "extension": {
                            "id": self.ident,
                            "name": self.manifest["name"],
                            "version": self.manifest["version"],
                            "packageDir": str(self.package_dir),
                        },
                        "host": {"version": self.host_version},
                        "dirs": {
                            "package": str(self.package_dir),
                            "data": str(self.data_dir),
                            "logs": str(self.log_dir),
                        },
                    },
                    timeout=INITIALIZE_TIMEOUT,
                )
            except BaseException:
                self.terminate()
                raise
            self.status = "active"

    def _fail_all(self, message: str) -> None:
        with self._pending_lock:
            pending = list(self._pending.values())
            self._pending.clear()
        for item in pending:
            item.error = {"code": INTERNAL_ERROR, "message": message}
            item.event.set()

    def _write(self, payload: dict[str, Any]) -> None:
        process = self._process
        stream = process.stdin if process is not None else None
        if stream is None or process is None or process.poll() is not None:
            raise ExtensionError(NOT_ACTIVE, "Extension process is not running")
        line = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8") + b"\n"
        if len(line) > MAX_MESSAGE_BYTES:
            raise ExtensionError(INTERNAL_ERROR, "Message too large")
        with self._write_lock:
            try:
                stream.write(line)
                stream.flush()
            except (OSError, ValueError, BrokenPipeError) as exc:
                raise ExtensionError(NOT_ACTIVE, "Extension process is not running") from exc

    def request(self, method: str, params: dict[str, Any] | None = None, *, timeout: float = DEFAULT_REQUEST_TIMEOUT) -> Any:
        if not self.alive:
            raise ExtensionError(NOT_ACTIVE, "Extension process is not running")
        with self._pending_lock:
            self._next_id += 1
            request_id = self._next_id
            pending = _Pending()
            self._pending[request_id] = pending
        try:
            self._write({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params or {}})
        except BaseException:
            with self._pending_lock:
                self._pending.pop(request_id, None)
            raise
        if not pending.event.wait(timeout):
            with self._pending_lock:
                self._pending.pop(request_id, None)
            with contextlib.suppress(ExtensionError):
                self._write({"jsonrpc": "2.0", "method": "$/cancelRequest", "params": {"id": request_id}})
            raise ExtensionError(TIMEOUT, f"Extension request timed out: {method}")
        if pending.error is not None:
            error = pending.error
            raise ExtensionError(int(error.get("code", INTERNAL_ERROR)), str(error.get("message", "Extension error")))
        return pending.result

    def _read_loop(self) -> None:
        process = self._process
        if process is None or process.stdout is None:
            return
        try:
            for raw in process.stdout:
                if len(raw) > MAX_MESSAGE_BYTES:
                    logger.warning("扩展消息过大，已忽略: %s", self.ident)
                    continue
                try:
                    message = json.loads(raw.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    logger.warning("扩展输出不是合法 JSON，已忽略: %s", self.ident)
                    continue
                if not isinstance(message, dict):
                    continue
                if "method" in message and message.get("id") is not None:
                    threading.Thread(
                        target=self._handle_host_call,
                        args=(message,),
                        name=f"extension-call-{self.ident}",
                        daemon=True,
                    ).start()
                    continue
                request_id = message.get("id")
                if request_id in self._pending:
                    with self._pending_lock:
                        pending = self._pending.pop(request_id, None)
                    if pending is None:
                        continue
                    if isinstance(message.get("error"), dict):
                        pending.error = message["error"]
                    else:
                        pending.result = message.get("result")
                    pending.event.set()
        finally:
            if not self._stopping:
                code = process.poll()
                self.status = "error"
                self.error = f"扩展进程已退出（code={code}）"
                self._fail_all(self.error)

    def _read_stderr(self, process: subprocess.Popen[bytes]) -> None:
        stream = process.stderr
        if stream is None:
            return
        try:
            for raw in stream:
                if self._log_file is not None:
                    try:
                        self._log_file.write(raw)
                        self._log_file.flush()
                    except OSError:
                        pass
        finally:
            with contextlib.suppress(OSError):
                stream.close()

    def _handle_host_call(self, message: dict[str, Any]) -> None:
        request_id = message.get("id")
        params = message.get("params")
        try:
            if not isinstance(params, dict):
                raise ExtensionError(-32602, "host/call params must be an object")
            method = params.get("method")
            payload = params.get("params")
            if not isinstance(method, str) or not method:
                raise ExtensionError(-32602, "host/call method must be a string")
            result = self.api.call(self.ident, method, {} if payload is None else payload, host=self)
            response = {"jsonrpc": "2.0", "id": request_id, "result": result}
        except ExtensionError as error:
            response = {"jsonrpc": "2.0", "id": request_id, "error": {"code": error.code, "message": error.message}}
        except BaseException as exc:
            logger.exception("扩展宿主调用失败: %s", self.ident)
            response = {
                "jsonrpc": "2.0",
                "id": request_id,
                "error": {"code": INTERNAL_ERROR, "message": f"{type(exc).__name__}: {exc}"},
            }
        with contextlib.suppress(ExtensionError):
            self._write(response)

    def subscribe(self, methods: list[str]) -> None:
        with self._subscriptions_lock:
            self._subscriptions.update(methods)

    def unsubscribe(self, methods: list[str]) -> None:
        with self._subscriptions_lock:
            self._subscriptions.difference_update(methods)

    def wants(self, method: str) -> bool:
        with self._subscriptions_lock:
            patterns = tuple(self._subscriptions)
        return any(
            pattern == method or (pattern.endswith("*") and method.startswith(pattern[:-1])) for pattern in patterns
        )

    def notify_event(self, method: str, params: dict[str, Any]) -> None:
        if not self.alive or not self.wants(method):
            return
        with contextlib.suppress(queue.Full):
            self._notify_queue.put_nowait({"jsonrpc": "2.0", "method": "event", "params": {"method": method, "params": params}})

    def _write_notifications(self) -> None:
        while not self._stopping:
            try:
                payload = self._notify_queue.get(timeout=0.5)
            except queue.Empty:
                continue
            try:
                self._write(payload)
            except ExtensionError:
                return

    def terminate(self) -> None:
        self._stopping = True
        process = self._process
        if process is not None:
            if process.poll() is None:
                try:
                    process.terminate()
                    process.wait(timeout=2)
                except (OSError, subprocess.TimeoutExpired):
                    try:
                        process.kill()
                        process.wait(timeout=1)
                    except (OSError, subprocess.TimeoutExpired):
                        pass
            for stream in (process.stdin, process.stdout, process.stderr):
                try:
                    if stream is not None:
                        stream.close()
                except OSError:
                    pass
        self._fail_all("Extension stopped")
        if self._log_file is not None:
            with contextlib.suppress(OSError):
                self._log_file.close()
            self._log_file = None
        self._process = None
        self.status = "inactive"
        self._notify_queue = queue.Queue(maxsize=NOTIFY_QUEUE_SIZE)

    def stop(self, timeout: float = 5.0) -> None:
        if self.alive:
            with contextlib.suppress(ExtensionError):
                self.request("lifecycle/deactivate", {}, timeout=min(timeout, 5.0))
        self.terminate()
