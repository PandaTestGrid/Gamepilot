"""GamePilot Python 扩展 SDK。

扩展是独立进程，通过 stdin/stdout 上的 JSON-RPC 2.0（每行一个对象）与宿主通信。
SDK 负责协议循环、生命周期、命令/视图分发；插件可以自由使用 Python 标准库和
自己的依赖访问文件、进程、网络和设备（没有宿主 API 权限沙箱）。

最小示例：

    from gamepilot_extension import Extension

    ext = Extension()

    @ext.command("hello")
    def hello(ctx, args):
        return {"device": ctx.engine("devices.list")}

    @ext.view("main")
    def main_view(ctx, state):
        return {"ui": {"type": "text", "text": "hello"}}

    if __name__ == "__main__":
        ext.run()
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
from collections.abc import Callable
from typing import Any, BinaryIO

__all__ = ["Extension", "ExtensionContext", "GamePilotError"]

log = logging.getLogger("gamepilot_extension")


class GamePilotError(RuntimeError):
    """宿主 API 返回错误时抛出。"""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


class _Pending:
    def __init__(self) -> None:
        self.event = threading.Event()
        self.result: Any = None
        self.error: dict[str, Any] | None = None


class ExtensionContext:
    def __init__(self, extension: Extension):
        self._extension = extension

    @property
    def id(self) -> str:
        return str(self._extension.info.get("id", ""))

    @property
    def version(self) -> str:
        return str(self._extension.info.get("version", ""))

    @property
    def package_dir(self) -> str:
        return str(self._extension.dirs.get("package", ""))

    @property
    def data_dir(self) -> str:
        return str(self._extension.dirs.get("data", ""))

    @property
    def log_dir(self) -> str:
        return str(self._extension.dirs.get("logs", ""))

    @property
    def host_version(self) -> str:
        return str(self._extension.host.get("version", ""))

    @property
    def cancelled(self) -> bool:
        event = self._extension.current_cancel
        return bool(event is not None and event.is_set())

    def call(self, method: str, params: dict[str, Any] | None = None) -> Any:
        """调用宿主能力：engine.call / vision.capture / devices.list / storage.* / events.*。"""
        if not isinstance(method, str) or not method:
            raise ValueError("method must be a non-empty string")
        return self._extension._host_call(method, {} if params is None else params)

    def engine(self, method: str, params: dict[str, Any] | None = None) -> Any:
        """调用引擎任意 RPC 方法（extension.* 与 engine.shutdown 除外）。"""
        return self.call("engine.call", {"method": method, "params": {} if params is None else params})

    def capture(self, device_id: str) -> dict[str, Any]:
        return self.call("vision.capture", {"deviceId": device_id})

    def devices(self) -> list[dict[str, Any]]:
        return self.call("devices.list").get("devices", [])

    def storage_get(self, key: str) -> Any:
        return self.call("storage.get", {"key": key}).get("value")

    def storage_set(self, key: str, value: Any) -> None:
        self.call("storage.set", {"key": key, "value": value})

    def subscribe(self, methods: list[str]) -> None:
        self.call("events.subscribe", {"methods": methods})

    def unsubscribe(self, methods: list[str]) -> None:
        self.call("events.unsubscribe", {"methods": methods})


class Extension:
    def __init__(self) -> None:
        self.info: dict[str, Any] = {}
        self.host: dict[str, Any] = {}
        self.dirs: dict[str, Any] = {}
        self._commands: dict[str, Callable[[ExtensionContext, dict[str, Any]], Any]] = {}
        self._views: dict[str, Callable[[ExtensionContext, Any], Any]] = {}
        self._actions: dict[str, Callable[[ExtensionContext, str, dict[str, Any], Any], Any]] = {}
        self._rpc: dict[str, Callable[[ExtensionContext, dict[str, Any]], Any]] = {}
        self._activators: list[Callable[[ExtensionContext], None]] = []
        self._deactivators: list[Callable[[ExtensionContext], None]] = []
        self._event_handlers: list[Callable[[ExtensionContext, str, dict[str, Any]], None]] = []
        self._context = ExtensionContext(self)
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[int, _Pending] = {}
        self._next_id = 0
        self._queue: list[dict[str, Any]] = []
        self._queue_condition = threading.Condition()
        self._incoming: dict[int, threading.Event] = {}
        self.current_cancel: threading.Event | None = None
        self._stop = threading.Event()
        self._started = False

    # ---------- 注册装饰器 ----------
    def command(self, name: str):
        def decorator(fn: Callable[[ExtensionContext, dict[str, Any]], Any]):
            if not isinstance(name, str) or not name:
                raise ValueError("command name must be a non-empty string")
            self._commands[name] = fn
            return fn

        return decorator

    def view(self, view_id: str):
        def decorator(fn: Callable[[ExtensionContext, Any], Any]):
            if not isinstance(view_id, str) or not view_id:
                raise ValueError("view id must be a non-empty string")
            self._views[view_id] = fn
            return fn

        return decorator

    def view_action(self, view_id: str):
        def decorator(fn: Callable[[ExtensionContext, str, dict[str, Any], Any], Any]):
            if not isinstance(view_id, str) or not view_id:
                raise ValueError("view id must be a non-empty string")
            self._actions[view_id] = fn
            return fn

        return decorator

    def rpc(self, method: str):
        def decorator(fn: Callable[[ExtensionContext, dict[str, Any]], Any]):
            if not isinstance(method, str) or not method:
                raise ValueError("rpc method must be a non-empty string")
            self._rpc[method] = fn
            return fn

        return decorator

    def on_activate(self, fn: Callable[[ExtensionContext], None]):
        self._activators.append(fn)
        return fn

    def on_deactivate(self, fn: Callable[[ExtensionContext], None]):
        self._deactivators.append(fn)
        return fn

    def on_event(self, fn: Callable[[ExtensionContext, str, dict[str, Any]], None]):
        self._event_handlers.append(fn)
        return fn

    # ---------- 协议 ----------
    def _write(self, payload: dict[str, Any]) -> None:
        line = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n"
        with self._write_lock:
            sys.stdout.buffer.write(line.encode("utf-8"))
            sys.stdout.buffer.flush()

    def _send_request(self, method: str, params: dict[str, Any]) -> Any:
        with self._pending_lock:
            self._next_id += 1
            request_id = self._next_id
            pending = _Pending()
            self._pending[request_id] = pending
        self._write({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
        pending.event.wait()
        with self._pending_lock:
            self._pending.pop(request_id, None)
        if pending.error is not None:
            error = pending.error
            raise GamePilotError(int(error.get("code", -32603)), str(error.get("message", "host error")))
        return pending.result

    def _host_call(self, method: str, params: dict[str, Any]) -> Any:
        return self._send_request("host/call", {"method": method, "params": params})

    def _send_result(self, request_id: Any, result: Any) -> None:
        self._write({"jsonrpc": "2.0", "id": request_id, "result": result})

    def _send_error(self, request_id: Any, code: int, message: str) -> None:
        self._write({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}})

    def _read_loop(self, stream: BinaryIO) -> None:
        try:
            for raw in stream:
                try:
                    line = raw.decode("utf-8").strip()
                    if not line:
                        continue
                    message = json.loads(line)
                except (UnicodeDecodeError, json.JSONDecodeError):
                    log.warning("忽略无法解析的宿主消息")
                    continue
                if not isinstance(message, dict):
                    continue
                if "method" in message and message.get("id") is not None:
                    with self._queue_condition:
                        self._queue.append(message)
                        self._queue_condition.notify()
                elif "id" in message and "method" not in message:
                    with self._pending_lock:
                        pending = self._pending.get(message["id"])
                    if pending is None:
                        continue
                    if isinstance(message.get("error"), dict):
                        pending.error = message["error"]
                    else:
                        pending.result = message.get("result")
                    pending.event.set()
                else:
                    method = message.get("method")
                    if method == "$/cancelRequest":
                        params = message.get("params")
                        if isinstance(params, dict):
                            event = self._incoming.get(params.get("id"))
                            if event is not None:
                                event.set()
                    elif method == "event":
                        params = message.get("params")
                        if isinstance(params, dict):
                            with self._queue_condition:
                                self._queue.append({"_event": params})
                                self._queue_condition.notify()
        finally:
            if stream is not sys.stdin.buffer:
                stream.close()
            with self._pending_lock:
                for pending in self._pending.values():
                    pending.error = {"code": -32002, "message": "host closed"}
                    pending.event.set()
            self._stop.set()
            with self._queue_condition:
                self._queue_condition.notify_all()

    def _dispatch(self, message: dict[str, Any]) -> Any:
        method = message.get("method")
        params = message.get("params") or {}
        if not isinstance(params, dict):
            raise ValueError("params must be an object")
        ctx = self._context
        if method == "lifecycle/initialize":
            self.info = dict(params.get("extension") or {})
            self.host = dict(params.get("host") or {})
            self.dirs = dict(params.get("dirs") or {})
            for activate in self._activators:
                activate(ctx)
            return {}
        if method == "command/execute":
            name = params.get("command")
            handler = self._commands.get(name) if isinstance(name, str) else None
            if handler is None:
                raise GamePilotError(-32601, f"Unknown command: {name}")
            args = params.get("args")
            return handler(ctx, args if isinstance(args, dict) else {})
        if method == "view/render":
            view = params.get("view")
            handler = self._views.get(view) if isinstance(view, str) else None
            if handler is None:
                raise GamePilotError(-32601, f"Unknown view: {view}")
            return handler(ctx, params.get("state"))
        if method == "view/action":
            view = params.get("view")
            action = params.get("action")
            if not isinstance(view, str) or not isinstance(action, str):
                raise ValueError("view/action requires view and action")
            handler = self._actions.get(view)
            state = params.get("state")
            values = params.get("values")
            if handler is None:
                return {"state": state}
            result = handler(ctx, action, values if isinstance(values, dict) else {}, state)
            return {"state": state if result is None else result}
        if method == "rpc/call":
            name = params.get("method")
            handler = self._rpc.get(name) if isinstance(name, str) else None
            if handler is None:
                raise GamePilotError(-32601, f"Unknown rpc method: {name}")
            call_params = params.get("params")
            return handler(ctx, call_params if isinstance(call_params, dict) else {})
        if method == "lifecycle/deactivate":
            for deactivate in self._deactivators:
                deactivate(ctx)
            return {}
        raise GamePilotError(-32601, f"Unknown method: {method}")

    def run(self) -> None:
        if self._started:
            raise RuntimeError("Extension.run() can only be called once")
        self._started = True
        logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(levelname)s %(name)s: %(message)s")
        stream = sys.stdin.buffer
        if sys.platform == "win32" and not stream.isatty():
            # A blocking read on stdin can stall DLL initialization (e.g. NumPy)
            # until another request arrives. Give the RPC reader a private fd
            # and leave an immediately readable EOF on the process's stdin.
            fd = stream.fileno()
            stream = os.fdopen(os.dup(fd), "rb")
            with open(os.devnull, "rb") as empty:
                os.dup2(empty.fileno(), fd)
        reader = threading.Thread(target=self._read_loop, args=(stream,), name="extension-io", daemon=True)
        reader.start()
        while not self._stop.is_set():
            with self._queue_condition:
                while not self._queue and not self._stop.is_set():
                    self._queue_condition.wait(timeout=0.5)
                if self._stop.is_set():
                    break
                message = self._queue.pop(0)
            if "_event" in message:
                event = message["_event"]
                method = event.get("method")
                payload = event.get("params")
                if isinstance(method, str) and isinstance(payload, dict):
                    for handler in self._event_handlers:
                        try:
                            handler(self._context, method, payload)
                        except Exception as error:
                            log.error("事件处理失败 %s: %s", method, error, exc_info=True)
                continue
            request_id = message.get("id")
            method = message.get("method")
            cancel = threading.Event()
            self._incoming[request_id] = cancel
            self.current_cancel = cancel
            try:
                result = self._dispatch(message)
                self._send_result(request_id, result)
            except GamePilotError as error:
                self._send_error(request_id, error.code, error.message)
            except Exception as error:
                log.error("处理 %s 失败: %s", method, error, exc_info=True)
                self._send_error(request_id, -32603, f"{type(error).__name__}: {error}")
            finally:
                self._incoming.pop(request_id, None)
                self.current_cancel = None
            if method == "lifecycle/deactivate":
                self._stop.set()


if __name__ == "__main__":
    raise SystemExit("gamepilot_extension 是扩展 SDK，请在你的扩展入口中创建 Extension() 并调用 run()")
