"""Host capabilities exposed to trusted extension runtimes.

插件进程本身拥有完整 OS 权限；这里只提供与 GamePilot 宿主集成的能力：
通用引擎 RPC 桥（engine.call）、当前帧捕获、已连接设备列表、插件存储和事件订阅。
"""

from __future__ import annotations

import json
import re
import threading
from typing import Any

from .errors import (
    INTERNAL_ERROR,
    INVALID_PARAMS,
    MESSAGE_TOO_LARGE,
    METHOD_NOT_FOUND,
    NOT_ACTIVE,
    TIMEOUT,
    ExtensionError,
)

MAX_PARAMS_BYTES = 1024 * 1024
MAX_STORAGE_BYTES = 1024 * 1024
MAX_TIMEOUT_MS = 600_000
DEFAULT_TIMEOUT_MS = 60_000
_STORAGE_KEY = re.compile(r"[A-Za-z0-9._-]{1,128}")
_BLOCKED_ENGINE_PREFIXES = ("extension.",)
_BLOCKED_ENGINE_METHODS = {"engine.shutdown"}


def _json_size(value: Any, what: str, limit: int = MAX_PARAMS_BYTES) -> bytes:
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ExtensionError(INVALID_PARAMS, f"{what} must be valid JSON") from exc
    if len(encoded) > limit:
        raise ExtensionError(MESSAGE_TOO_LARGE, f"{what} too large")
    return encoded


def _params(payload: Any, required: set[str], optional: set[str] | None = None) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise ExtensionError(INVALID_PARAMS, "params must be an object")
    keys = set(payload)
    if not required <= keys or keys - required - (optional or set()):
        raise ExtensionError(INVALID_PARAMS, "Invalid parameters")
    return payload


def _timeout(value: Any) -> int:
    if value is None:
        return DEFAULT_TIMEOUT_MS
    if type(value) is not int or not 1 <= value <= MAX_TIMEOUT_MS:
        raise ExtensionError(INVALID_PARAMS, "timeoutMs must be an integer within 1–600000")
    return value


class HostApi:
    def __init__(
        self, manager: Any, sessions: Any = None, vision: Any = None, input_service: Any = None
    ) -> None:
        self._manager = manager
        self._sessions = sessions if sessions is not None else getattr(vision, "sessions", None)
        self._vision = vision
        self._input = input_service
        self._perf: Any = None
        self._server: Any = None
        self._storage_lock = threading.Lock()

    def bind_server(self, server: Any) -> None:
        self._server = server

    def call(self, ident: str, method: str, params: Any = None, *, host: Any = None, timeout_ms: int | None = None) -> Any:
        if not isinstance(method, str) or method not in _METHODS:
            raise ExtensionError(METHOD_NOT_FOUND, "Unknown host API method")
        if self._manager is None:
            raise ExtensionError(NOT_ACTIVE, "Extensions are not available")
        self._manager.require_enabled(ident)
        payload = {} if params is None else params
        if not isinstance(payload, dict):
            raise ExtensionError(INVALID_PARAMS, "params must be an object")
        _json_size(payload, "Host API params")
        if timeout_ms is None:
            timeout_ms = (
                _timeout(payload.get("timeoutMs"))
                if method == "engine.call"
                else DEFAULT_TIMEOUT_MS
            )
        timeout_ms = _timeout(timeout_ms)
        handler = _METHODS[method]
        try:
            return self._run_with_timeout(
                lambda: handler(self, ident, payload, host),
                timeout_ms,
            )
        except ExtensionError:
            raise
        except BaseException as exc:
            raise ExtensionError(INTERNAL_ERROR, f"{type(exc).__name__}: {exc}") from None

    @staticmethod
    def _run_with_timeout(fn: Any, timeout_ms: int) -> Any:
        result: dict[str, Any] = {}

        def worker() -> None:
            try:
                result["value"] = fn()
            except BaseException as exc:
                result["error"] = exc

        thread = threading.Thread(target=worker, name="extension-host-api", daemon=True)
        thread.start()
        thread.join(timeout_ms / 1000)
        if thread.is_alive():
            raise ExtensionError(TIMEOUT, "Host API call timed out")
        if "error" in result:
            error = result["error"]
            if isinstance(error, ExtensionError):
                raise error
            if isinstance(error, (KeyError, LookupError)):
                raise ExtensionError(METHOD_NOT_FOUND, f"Unknown method: {error}")
            if isinstance(error, ValueError):
                raise ExtensionError(INVALID_PARAMS, str(error))
            raise ExtensionError(INTERNAL_ERROR, f"{type(error).__name__}: {error}")
        return result.get("value")

    # ---------- methods ----------
    def _engine_call(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident
        _ = host
        params = _params(payload, {"method"}, {"params", "timeoutMs"})
        method = params["method"]
        if not isinstance(method, str) or not method or len(method) > 128:
            raise ExtensionError(INVALID_PARAMS, "Invalid engine method")
        if method in _BLOCKED_ENGINE_METHODS or method.startswith(_BLOCKED_ENGINE_PREFIXES):
            raise ExtensionError(INVALID_PARAMS, f"Method is reserved for the host: {method}")
        call_params = params.get("params", {})
        if call_params is None:
            call_params = {}
        if not isinstance(call_params, dict):
            raise ExtensionError(INVALID_PARAMS, "engine.call params must be an object")
        timeout_ms = _timeout(params.get("timeoutMs"))
        server = self._server
        if server is None:
            raise ExtensionError(NOT_ACTIVE, "Engine bridge is not bound")
        return self._run_with_timeout(lambda: server.dispatch_internal(method, call_params), timeout_ms)

    def _devices_list(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident, host
        _params(payload, set())
        devices = []
        sessions = getattr(self._sessions, "sessions", {}) if self._sessions is not None else {}
        for device_id, session in list(sessions.items()):
            controller = getattr(session, "controller", None)
            name = getattr(controller, "display_name", None)
            platform = getattr(controller, "scheme", None)
            devices.append(
                {
                    "id": device_id,
                    "name": name if isinstance(name, str) and name else device_id,
                    "platform": platform if isinstance(platform, str) and platform else "unknown",
                }
            )
        return {"devices": devices}

    def _vision_capture(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident, host
        params = _params(payload, {"deviceId"})
        if self._vision is None:
            raise ExtensionError(NOT_ACTIVE, "Vision service is not available")
        result = self._vision.capture({**params})
        if not isinstance(result, dict) or "imageBase64" not in result:
            raise ExtensionError(INTERNAL_ERROR, "Vision capture returned invalid payload")
        data = dict(result)
        image = data.pop("imageBase64")
        return {**data, "image": image, "imageBase64": image}

    @staticmethod
    def _vision_dispatch(method_name: str):
        def call(api: HostApi, ident: str, payload: dict[str, Any], host: Any) -> Any:
            _ = host
            if api._vision is None:
                raise ExtensionError(NOT_ACTIVE, "Vision service is not available")
            handler = getattr(api._vision, method_name, None)
            if handler is None:
                raise ExtensionError(METHOD_NOT_FOUND, f"Unknown vision method: {method_name}")
            if method_name == "chess":
                return handler(payload, extension_dir=api._manager.package_dir(ident))
            if method_name == "models":
                return handler()
            return handler(payload)

        return call

    @staticmethod
    def _device_dispatch(method_name: str):
        def call(api: HostApi, ident: str, payload: dict[str, Any], host: Any) -> Any:
            _ = ident, host
            if api._input is None:
                raise ExtensionError(NOT_ACTIVE, "Device input service is not available")
            handler = getattr(api._input, method_name, None)
            if handler is None:
                raise ExtensionError(METHOD_NOT_FOUND, f"Unknown device method: {method_name}")
            return handler(payload)

        return call

    def _model_infer(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident, host
        params = _params(payload, {"component", "input"}, {"timeout_ms"})
        component = params["component"]
        if not isinstance(component, str) or not component or len(component) > 128:
            raise ExtensionError(INVALID_PARAMS, "Invalid component id")
        timeout_ms = params.get("timeout_ms", 30_000)
        if type(timeout_ms) is not int or not 1 <= timeout_ms <= 600_000:
            raise ExtensionError(INVALID_PARAMS, "Invalid timeout_ms")
        from ..model_components import MODEL_COMPONENTS

        return MODEL_COMPONENTS.infer(component, params["input"], timeout_ms)

    def _perf_call(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = host
        params = _params(payload, {"component", "method"}, {"params"})
        component = params["component"]
        method = params["method"]
        if not isinstance(component, str) or not component or len(component) > 128:
            raise ExtensionError(INVALID_PARAMS, "Invalid component id")
        if not isinstance(method, str) or not method.startswith("perf."):
            raise ExtensionError(INVALID_PARAMS, "Invalid perf method")
        data = params.get("params", {})
        if not isinstance(data, dict):
            raise ExtensionError(INVALID_PARAMS, "perf params must be an object")
        if self._perf is None:
            from .perf import PerfService

            self._perf = PerfService()
        return self._perf.call(ident, component, method, data)

    def _storage_path(self, ident: str) -> Any:
        return self._manager.storage_path(ident)

    def _storage_read(self, ident: str) -> dict[str, Any]:
        path = self._storage_path(ident)
        with self._storage_lock:
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                return {}
            return data if isinstance(data, dict) else {}

    def _storage_write(self, ident: str, data: dict[str, Any]) -> None:
        path = self._storage_path(ident)
        _json_size(data, "Extension storage", MAX_STORAGE_BYTES + 1)
        with self._storage_lock:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")

    def _storage_get(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = host
        params = _params(payload, {"key"})
        key = params["key"]
        if not isinstance(key, str) or not _STORAGE_KEY.fullmatch(key):
            raise ExtensionError(INVALID_PARAMS, "Invalid storage key")
        return {"value": self._storage_read(ident).get(key)}

    def _storage_set(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = host
        params = _params(payload, {"key", "value"})
        key = params["key"]
        if not isinstance(key, str) or not _STORAGE_KEY.fullmatch(key):
            raise ExtensionError(INVALID_PARAMS, "Invalid storage key")
        value = params["value"]
        _json_size(value, "Storage value", MAX_STORAGE_BYTES)
        data = self._storage_read(ident)
        data[key] = value
        self._storage_write(ident, data)
        return {}

    @staticmethod
    def _methods(payload: dict[str, Any]) -> list[str]:
        params = _params(payload, {"methods"})
        methods = params["methods"]
        if (
            not isinstance(methods, list)
            or len(methods) > 64
            or any(not isinstance(item, str) or not item or len(item) > 128 for item in methods)
        ):
            raise ExtensionError(INVALID_PARAMS, "Invalid event methods")
        return list(methods)

    def _events_subscribe(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident
        methods = self._methods(payload)
        if host is None:
            raise ExtensionError(NOT_ACTIVE, "Extension host is not active")
        host.subscribe(methods)
        return {}

    def _events_unsubscribe(self, ident: str, payload: dict[str, Any], host: Any) -> Any:
        _ = ident
        methods = self._methods(payload)
        if host is None:
            raise ExtensionError(NOT_ACTIVE, "Extension host is not active")
        host.unsubscribe(methods)
        return {}


_METHODS = {
    "engine.call": HostApi._engine_call,
    "devices.list": HostApi._devices_list,
    "vision.capture": HostApi._vision_capture,
    "vision.models": HostApi._vision_dispatch("models"),
    "vision.detect": HostApi._vision_dispatch("detect"),
    "vision.matchTemplates": HostApi._vision_dispatch("match_templates"),
    "vision.detectClassify": HostApi._vision_dispatch("detect_classify"),
    "vision.classify": HostApi._vision_dispatch("classify"),
    "vision.chess": HostApi._vision_dispatch("chess"),
    "vision.gomoku": HostApi._vision_dispatch("gomoku"),
    "vision.go": HostApi._vision_dispatch("go"),
    "device.tap": HostApi._device_dispatch("tap"),
    "device.swipe": HostApi._device_dispatch("swipe"),
    "device.press": HostApi._device_dispatch("press"),
    "device.text": HostApi._device_dispatch("text"),
    "model.infer": HostApi._model_infer,
    "perf.call": HostApi._perf_call,
    "storage.get": HostApi._storage_get,
    "storage.set": HostApi._storage_set,
    "events.subscribe": HostApi._events_subscribe,
    "events.unsubscribe": HostApi._events_unsubscribe,
}
