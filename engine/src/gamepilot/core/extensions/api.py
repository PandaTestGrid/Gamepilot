"""Validated host capability gateway for extension runtimes and panels."""

from __future__ import annotations

import json
import re
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .errors import (
    BUSY,
    CANCELLED,
    INTERNAL_ERROR,
    INVALID_PARAMS,
    MESSAGE_TOO_LARGE,
    METHOD_NOT_FOUND,
    NOT_ACTIVE,
    NOT_AVAILABLE,
    PERMISSION_DENIED,
    TIMEOUT,
    ExtensionError,
)

PERMISSIONS = frozenset({"storage", "device.read", "device.input", "device.app", "vision.read"})
METHOD_PERMISSIONS = {
    "devices.list": "device.read",
    "device.tap": "device.input",
    "device.swipe": "device.input",
    "device.press": "device.input",
    "device.text": "device.input",
    "device.launch": "device.app",
    "device.stop": "device.app",
    "vision.capture": "vision.read",
    "vision.detect": "vision.read",
    "vision.matchTemplates": "vision.read",
    "vision.detectClassify": "vision.read",
    "vision.classify": "vision.read",
    "storage.get": "storage",
    "storage.set": "storage",
}
MAX_PARAMS_BYTES = 1024 * 1024
MAX_STORAGE_BYTES = 1024 * 1024
MAX_CONCURRENT_CALLS = 4
MAX_TIMEOUT_MS = 600_000
DEFAULT_TIMEOUT_MS = 60_000
_STORAGE_KEY = re.compile(r"[A-Za-z0-9._-]{1,128}")


@dataclass(frozen=True)
class ExtensionContext:
    extension_id: str
    device_id: str | None = None


def _params(payload: Any, required: set[str], optional: set[str] | None = None) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Invalid parameters")
    keys = set(payload)
    if not required <= keys or keys - required - (optional or set()):
        raise ValueError("Invalid parameters")
    return payload


def _device_id(payload: dict) -> str:
    value = payload.get("deviceId")
    if not isinstance(value, str) or not value or len(value) > 256:
        raise ValueError("Invalid deviceId")
    return value


def _json_bytes(value: Any) -> bytes:
    try:
        text = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise ValueError("Value must be valid JSON") from exc
    return text.encode("utf-8")


class ExtensionApi:
    def __init__(self, extensions, sessions, vision=None, input_service=None):
        self._extensions = extensions
        self._sessions = sessions
        self._vision = vision
        self._input = input_service
        self._slot_lock = threading.Lock()
        self._active: dict[str, int] = {}
        self._storage_lock = threading.Lock()

    def call(
        self,
        ident: str,
        method: str,
        params: Any = None,
        *,
        context: ExtensionContext | None = None,
        cancel: threading.Event | None = None,
        timeout_ms: int | None = DEFAULT_TIMEOUT_MS,
    ) -> Any:
        if not isinstance(method, str) or method not in METHOD_PERMISSIONS:
            raise ExtensionError(METHOD_NOT_FOUND, "Unknown host API method")
        try:
            self._extensions.access(ident, METHOD_PERMISSIONS[method])
        except BaseException as exc:
            raise self._translate(exc) from None
        if context is None:
            context = ExtensionContext(ident)
        if not isinstance(context, ExtensionContext) or context.extension_id != ident:
            raise ExtensionError(INVALID_PARAMS, "Invalid extension context")
        payload = {} if params is None else params
        if not isinstance(payload, dict):
            raise ExtensionError(INVALID_PARAMS, "Invalid parameters")
        try:
            if len(_json_bytes(payload)) > MAX_PARAMS_BYTES:
                raise ExtensionError(MESSAGE_TOO_LARGE, "Host API params exceed 1 MiB")
        except ValueError as exc:
            raise ExtensionError(INVALID_PARAMS, str(exc)) from None
        if timeout_ms is None:
            timeout_ms = DEFAULT_TIMEOUT_MS
        if type(timeout_ms) is not int or not 1 <= timeout_ms <= MAX_TIMEOUT_MS:
            raise ExtensionError(INVALID_PARAMS, "timeoutMs must be an integer within 1–600000")
        if cancel is not None and cancel.is_set():
            raise ExtensionError(CANCELLED, "Host API call cancelled")
        self._acquire_slot(ident)
        request_cancel = cancel or threading.Event()
        result: dict[str, Any] = {}

        def worker() -> None:
            try:
                result["value"] = self._dispatch(ident, method, payload, context, request_cancel)
            except BaseException as exc:
                result["error"] = exc
            finally:
                self._release_slot(ident)

        thread = threading.Thread(target=worker, name="extension-host-api", daemon=True)
        try:
            thread.start()
        except BaseException:
            self._release_slot(ident)
            raise
        thread.join(timeout_ms / 1000)
        if thread.is_alive():
            request_cancel.set()
            raise ExtensionError(TIMEOUT, "Host API call timed out")
        if "error" in result:
            raise self._translate(result["error"]) from None
        return result.get("value")

    def _acquire_slot(self, ident: str) -> None:
        with self._slot_lock:
            active = self._active.get(ident, 0)
            if active >= MAX_CONCURRENT_CALLS:
                raise ExtensionError(BUSY, "Too many concurrent host API calls")
            self._active[ident] = active + 1

    def _release_slot(self, ident: str) -> None:
        with self._slot_lock:
            active = self._active.get(ident, 0) - 1
            if active > 0:
                self._active[ident] = active
            else:
                self._active.pop(ident, None)

    def _dispatch(self, ident, method, payload, context, cancel):
        if method == "devices.list":
            _params(payload, set())
            devices = []
            for device_id, session in self._sessions.sessions.items():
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
        if method == "storage.get":
            return self._storage_get(ident, payload)
        if method == "storage.set":
            return self._storage_set(ident, payload)
        if method.startswith("device."):
            return self._device(method, payload, context, cancel)
        if method.startswith("vision."):
            return self._vision_call(method, payload, context, cancel)
        raise ExtensionError(METHOD_NOT_FOUND, "Unknown host API method")

    def _check_device_context(self, payload: Any, context: ExtensionContext) -> None:
        if not isinstance(payload, dict):
            raise ValueError("Invalid parameters")
        device_id = _device_id(payload)
        if context.device_id != device_id:
            raise ExtensionError(INVALID_PARAMS, "Device does not match the current context")

    def _device(self, method, payload, context, cancel):
        if not isinstance(payload, dict):
            raise ValueError("Invalid parameters")
        self._check_device_context(payload, context)
        if self._input is None:
            raise ExtensionError(NOT_AVAILABLE, "Device input is not available")
        handlers = {
            "device.tap": self._input.tap,
            "device.swipe": self._input.swipe,
            "device.press": self._input.press,
            "device.text": self._input.text,
            "device.launch": self._input.launch,
            "device.stop": self._input.stop,
        }
        try:
            return handlers[method](payload, cancel)
        except KeyError:
            raise ValueError("Unknown device") from None

    def _vision_call(self, method, payload, context, cancel):
        if not isinstance(payload, dict):
            raise ValueError("Invalid parameters")
        self._check_device_context(payload, context)
        if self._vision is None:
            raise ExtensionError(NOT_AVAILABLE, "Vision service is not available")
        methods = {
            "vision.capture": self._vision.capture,
            "vision.detect": self._vision.detect,
            "vision.matchTemplates": self._vision.match_templates,
            "vision.detectClassify": self._vision.detect_classify,
            "vision.classify": self._vision.classify,
        }
        result = methods[method](payload, cancel)
        return self._public_frame_result(result)

    @staticmethod
    def _public_frame_result(result: Any) -> Any:
        if not isinstance(result, dict) or "imageBase64" not in result:
            return result
        public = dict(result)
        public["image"] = public.pop("imageBase64")
        return public

    @staticmethod
    def _storage_key(payload: Any) -> str:
        key = payload.get("key")
        if not isinstance(key, str) or not _STORAGE_KEY.fullmatch(key):
            raise ValueError("Invalid storage key")
        return key

    def _read_storage(self, path: Path) -> dict:
        if not path.exists():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ExtensionError(INTERNAL_ERROR, "Extension storage is corrupted") from exc
        if not isinstance(data, dict):
            raise ExtensionError(INTERNAL_ERROR, "Extension storage is corrupted")
        return data

    def _storage_get(self, ident, payload):
        _params(payload, {"key"})
        key = self._storage_key(payload)
        path = self._extensions.storage_path(ident)
        with self._storage_lock:
            return {"value": self._read_storage(path).get(key)}

    def _storage_set(self, ident, payload):
        _params(payload, {"key", "value"})
        key = self._storage_key(payload)
        value = payload["value"]
        if len(_json_bytes(value)) > MAX_STORAGE_BYTES:
            raise ExtensionError(MESSAGE_TOO_LARGE, "Storage value exceeds 1 MiB")
        path = self._extensions.storage_path(ident)
        with self._storage_lock:
            data = self._read_storage(path)
            data[key] = value
            temporary = path.parent / (".storage-" + uuid.uuid4().hex)
            try:
                temporary.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")
                temporary.replace(path)
            finally:
                temporary.unlink(missing_ok=True)
        return {}

    @staticmethod
    def _translate(exc: BaseException) -> ExtensionError:
        if isinstance(exc, ExtensionError):
            return exc
        message = str(exc)
        if isinstance(exc, PermissionError):
            code = NOT_ACTIVE if "disabled" in message.lower() or "shut down" in message.lower() else PERMISSION_DENIED
            return ExtensionError(code, message)
        if isinstance(exc, (FileNotFoundError, KeyError)):
            return ExtensionError(INVALID_PARAMS, "Unknown device" if isinstance(exc, KeyError) else "Extension is not active")
        if isinstance(exc, TimeoutError):
            return ExtensionError(TIMEOUT, "Host API call timed out")
        if isinstance(exc, NotImplementedError):
            return ExtensionError(NOT_AVAILABLE, message or "Not available")
        if isinstance(exc, ValueError):
            lowered = message.lower()
            if "not an installed registered" in lowered or "not configured" in lowered or "未配置" in message:
                return ExtensionError(NOT_AVAILABLE, message)
            return ExtensionError(INVALID_PARAMS, message)
        if isinstance(exc, RuntimeError):
            lowered = message.lower()
            if "cancel" in lowered:
                return ExtensionError(CANCELLED, message)
            if "busy" in lowered or "正忙" in message:
                return ExtensionError(BUSY, message)
            if "shut down" in lowered or "disabled" in lowered:
                return ExtensionError(NOT_ACTIVE, message)
            return ExtensionError(INTERNAL_ERROR, message)
        return ExtensionError(INTERNAL_ERROR, message or "Internal error")
