"""Installed extension lifecycle, package versions and runtime hosts."""

from __future__ import annotations

import contextlib
import json
import logging
import re
import shutil
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ...config import config_dir
from .api import HostApi
from .archive import current_platform, extract, parse_manifest
from .compat import HOST_VERSION, check_engines
from .errors import INVALID_PARAMS, ExtensionError
from .host import ExtensionHost
from .ui import validate_state, validate_ui, validate_values

logger = logging.getLogger("gamepilot.extensions")

_ID_CHARS = set("abcdefghijklmnopqrstuvwxyz0123456789._-")
_VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")


def _ident(value: object) -> str:
    if not isinstance(value, str) or not value or len(value) > 64 or not value[0].isalnum() or any(
        char not in _ID_CHARS for char in value
    ):
        raise ValueError("Invalid extension id")
    return value


def _version(value: object) -> str:
    if not isinstance(value, str) or not _VERSION.fullmatch(value):
        raise ValueError("Invalid extension version")
    return value


class Extensions:
    def __init__(self, root: Path | None = None):
        self._root = root
        self._lock = threading.RLock()
        self._shutdown = False
        self._hosts: dict[str, ExtensionHost] = {}
        self._api: HostApi | None = None
        self._server: Any = None
        self._notify_listener: Any = None

    @property
    def root(self) -> Path:
        return self._root if self._root is not None else Path(config_dir()) / "extensions"

    # ---------- binding to the engine ----------
    def bind(
        self, server: Any, *, sessions: Any = None, vision: Any = None, input_service: Any = None
    ) -> None:
        self._server = server
        self._api = HostApi(self, sessions=sessions, vision=vision, input_service=input_service)
        self._api.bind_server(server)
        add = getattr(server, "add_notify_listener", None)
        if callable(add) and self._notify_listener is None:
            self._notify_listener = self._on_notification
            add(self._notify_listener)

    def _on_notification(self, method: str, params: dict[str, Any]) -> None:
        for host in list(self._hosts.values()):
            try:
                host.notify_event(method, params)
            except Exception:
                logger.exception("转发扩展事件失败: %s", host.ident)

    def activate_startup(self) -> None:
        """后台激活声明了 onStartup 的已启用扩展。"""
        with self._lock:
            candidates = []
            if self.root.exists():
                for base in sorted(self.root.iterdir()):
                    if not base.is_dir() or base.name.startswith("."):
                        continue
                    try:
                        _package, manifest, metadata = self._read(base.name)
                        if metadata["enabled"] and "onStartup" in manifest.get("activationEvents", []):
                            candidates.append(base.name)
                    except (OSError, ValueError, KeyError, TypeError):
                        continue
        for ident in candidates:
            try:
                self._host_for(ident)
            except Exception:
                logger.exception("启动扩展失败: %s", ident)

    # ---------- package metadata ----------
    def _base(self, ident: str) -> Path:
        base = self.root / _ident(ident)
        if base.is_symlink():
            raise ValueError("Extension directory cannot be a link")
        return base

    def _read_version(self, base: Path, ident: str, version: object) -> tuple[Path, dict[str, Any]]:
        package = base / _version(version)
        if package.is_symlink() or not package.is_dir():
            raise ValueError("Extension package does not exist")
        manifest = parse_manifest((package / "extension.json").read_bytes())
        if manifest["id"] != ident or manifest["version"] != version:
            raise ValueError("Invalid extension metadata")
        return package, manifest

    def _read(self, ident: str) -> tuple[Path, dict[str, Any], dict[str, Any]]:
        base = self._base(ident)
        metadata = json.loads((base / "current.json").read_text(encoding="utf-8"))
        package, manifest = self._read_version(base, ident, metadata.get("version"))
        if type(metadata.get("enabled")) is not bool:
            raise ValueError("Invalid extension metadata")
        return package, manifest, metadata

    def _read_allowed(self, ident: str) -> tuple[Path, dict[str, Any], dict[str, Any]]:
        if self._shutdown:
            raise PermissionError("Extensions shut down")
        package, manifest, metadata = self._read(ident)
        if not metadata["enabled"]:
            raise PermissionError("Extension is disabled")
        return package, manifest, metadata

    @staticmethod
    def _atomic(path: Path, data: dict[str, Any]) -> None:
        temporary = path.parent / (".metadata-" + uuid.uuid4().hex)
        try:
            temporary.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

    @staticmethod
    def _move_dir(source: Path, target: Path) -> None:
        for attempt in range(6):
            try:
                source.replace(target)
                return
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.25 * (attempt + 1))

    @staticmethod
    def _portable(manifest: dict[str, Any]) -> dict[str, Any]:
        return {key: value for key, value in manifest.items() if key not in {"checksums", "signature"}}

    def list(self) -> dict[str, Any]:
        with self._lock:
            extensions = []
            if self.root.exists():
                for base in sorted(self.root.iterdir()):
                    if not base.is_dir() or base.name.startswith("."):
                        continue
                    try:
                        package, manifest, metadata = self._read(base.name)
                        contributes = manifest.get("contributes") or {}
                        host = self._hosts.get(base.name)
                        entry: dict[str, Any] = {
                            **self._portable(manifest),
                            "enabled": metadata["enabled"],
                            "installed": True,
                            "path": str(package.resolve()),
                            "commands": list(contributes.get("commands", [])),
                            "views": list(contributes.get("views", [])),
                            "runtime": {
                                "type": manifest["runtime"]["type"],
                                **(host.runtime_status() if host is not None else {"status": "inactive"}),
                            },
                        }
                        previous = metadata.get("previousVersion")
                        if isinstance(previous, str) and (base / previous).is_dir():
                            entry["previousVersion"] = previous
                        extensions.append(entry)
                    except (OSError, ValueError, KeyError, TypeError):
                        continue
            return {"extensions": extensions, "root": str(self.root.resolve())}

    # ---------- package changes ----------
    def _stop_host(self, ident: str, timeout: float = 5.0) -> None:
        with self._lock:
            host = self._hosts.pop(ident, None)
        if host is not None:
            host.stop(timeout=timeout)

    def _drop_host(self, ident: str) -> None:
        with self._lock:
            host = self._hosts.pop(ident, None)
        if host is not None:
            host.terminate()

    def install(self, source: Path | str, callback: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
        source = Path(source)
        if not source.is_file():
            raise ValueError("Extension package does not exist")
        self.root.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".staging-", dir=self.root))
        try:
            if callback:
                callback({"state": "installing", "progress": 0, "stage": "validate"})
            manifest = extract(source, staging)
            if current_platform() not in manifest["platforms"]:
                raise ValueError(f"扩展不支持当前平台（需要 {', '.join(manifest['platforms'])}）")
            check_engines(manifest)
            ident = manifest["id"]
            self._stop_host(ident)
            with self._lock:
                if self._shutdown:
                    raise RuntimeError("Extensions shut down")
                base = self._base(ident)
                base.mkdir(exist_ok=True)
                previous = None
                if (base / "current.json").exists():
                    try:
                        _, _, previous = self._read(ident)
                    except (OSError, ValueError, KeyError, TypeError):
                        # 旧平台/损坏的安装记录不阻塞覆盖安装（不兼容旧扩展，但允许原地迁移）。
                        previous = None
                target = base / manifest["version"]
                backup = base / (".backup-" + uuid.uuid4().hex)
                existed = target.exists()
                published = False
                try:
                    if existed:
                        self._move_dir(target, backup)
                    self._move_dir(staging, target)
                    published = True
                    metadata = {
                        "version": manifest["version"],
                        "enabled": previous["enabled"] if previous else True,
                        "installedAt": time.time(),
                    }
                    if previous and previous["version"] != manifest["version"]:
                        metadata["previousVersion"] = previous["version"]
                    elif previous and isinstance(previous.get("previousVersion"), str):
                        metadata["previousVersion"] = previous["previousVersion"]
                    self._atomic(base / "current.json", metadata)
                except BaseException:
                    if published:
                        shutil.rmtree(target)
                    if existed and backup.exists():
                        backup.replace(target)
                    raise
                if backup.exists():
                    shutil.rmtree(backup)
                (base / "data").mkdir(exist_ok=True)
                (base / "logs").mkdir(exist_ok=True)
            result = {
                "id": ident,
                "name": manifest["name"],
                "version": manifest["version"],
                "installed": True,
                "enabled": previous["enabled"] if previous else True,
            }
            if callback:
                with contextlib.suppress(Exception):
                    callback({"state": "ready", "progress": 100, "stage": "complete", **result})
            return result
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def set_enabled(self, ident: str, enabled: bool) -> dict[str, Any]:
        if type(enabled) is not bool:
            raise ValueError("enabled must be boolean")
        if not enabled:
            self._stop_host(ident)
        with self._lock:
            _package, manifest, metadata = self._read(ident)
            if enabled:
                check_engines(manifest)
            metadata["enabled"] = enabled
            self._atomic(self._base(ident) / "current.json", metadata)
        return {"id": ident, "enabled": enabled}

    def remove(self, ident: str) -> dict[str, Any]:
        self._stop_host(ident)
        with self._lock:
            base = self._base(ident)
            if base.exists():
                shutil.rmtree(base)
        return {"id": ident, "installed": False}

    def rollback(self, ident: str) -> dict[str, Any]:
        self._stop_host(ident)
        with self._lock:
            base = self._base(ident)
            _package, manifest, metadata = self._read(ident)
            previous_version = metadata.get("previousVersion")
            if (
                not isinstance(previous_version, str)
                or not previous_version
                or previous_version == metadata["version"]
            ):
                raise ValueError("没有可回滚的版本")
            _previous_package, previous_manifest = self._read_version(base, ident, previous_version)
            if current_platform() not in previous_manifest["platforms"]:
                raise ValueError(f"扩展不支持当前平台（需要 {', '.join(previous_manifest['platforms'])}）")
            check_engines(previous_manifest)
            new_metadata = {
                "version": previous_version,
                "enabled": metadata["enabled"],
                "installedAt": time.time(),
                "previousVersion": metadata["version"],
            }
            self._atomic(base / "current.json", new_metadata)
        return {
            "id": ident,
            "name": previous_manifest["name"],
            "version": previous_version,
            "previousVersion": manifest["version"],
            "installed": True,
            "enabled": new_metadata["enabled"],
        }

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown = True
            hosts = list(self._hosts.values())
            self._hosts.clear()
        for host in hosts:
            with contextlib.suppress(Exception):
                host.stop(timeout=2.0)
        server = self._server
        if server is not None and self._notify_listener is not None:
            remove = getattr(server, "remove_notify_listener", None)
            if callable(remove):
                remove(self._notify_listener)
        self._notify_listener = None

    # ---------- storage ----------
    def require_enabled(self, ident: str) -> dict[str, Any]:
        with self._lock:
            return self._read_allowed(ident)[1]

    def storage_path(self, ident: str) -> Path:
        with self._lock:
            package, _manifest, _metadata = self._read_allowed(ident)
            base = package.parent
            path = base / "data" / "storage.json"
            if path.is_symlink():
                raise ValueError("Extension storage cannot be a link")
            return path

    def package_dir(self, ident: str) -> Path:
        with self._lock:
            package, _manifest, _metadata = self._read_allowed(ident)
            return package

    # ---------- runtime calls ----------
    def _host_for(self, ident: str) -> tuple[ExtensionHost, dict[str, Any]]:
        with self._lock:
            package, manifest, _metadata = self._read_allowed(ident)
            base = package.parent
            host = self._hosts.get(ident)
            if host is None:
                if self._api is None:
                    raise RuntimeError("Extensions are not bound to an engine")
                host = ExtensionHost(
                    ident,
                    manifest,
                    package,
                    base / "data",
                    base / "logs",
                    self._api,
                    host_version=HOST_VERSION,
                )
                self._hosts[ident] = host
        if not host.alive:
            host.start()
        return host, manifest

    @staticmethod
    def _view_descriptor(manifest: dict[str, Any], view_id: str) -> dict[str, Any]:
        views = (manifest.get("contributes") or {}).get("views", [])
        view = next((item for item in views if item["id"] == view_id), None)
        if view is None:
            raise ExtensionError(INVALID_PARAMS, f"Unknown extension view: {view_id}")
        return dict(view)

    def _render_view(self, host: ExtensionHost, ident: str, manifest: dict[str, Any], view_id: str, state: Any) -> dict[str, Any]:
        view = self._view_descriptor(manifest, view_id)
        title = str(view["title"])
        result = host.request("view/render", {"view": view_id, "state": state})
        if not isinstance(result, dict) or "ui" not in result:
            raise ExtensionError(INVALID_PARAMS, "view/render must return {ui, state}")
        try:
            ui = validate_ui(result["ui"])
            new_state = validate_state(result.get("state", state))
        except ValueError as exc:
            raise ExtensionError(INVALID_PARAMS, str(exc)) from None
        return {
            "extension": {"id": ident, "name": manifest["name"], "version": manifest["version"]},
            "view": {"id": view_id, "title": title},
            "ui": ui,
            "state": new_state,
        }

    def view(self, ident: str, view_id: str, state: Any = None) -> dict[str, Any]:
        with self._lock:
            package, manifest, _metadata = self._read_allowed(ident)
        descriptor = self._view_descriptor(manifest, view_id)
        if descriptor.get("kind") == "web":
            html_path = (package / descriptor["entry"]).resolve()
            try:
                html_path.relative_to(package.resolve())
            except ValueError as exc:
                raise ExtensionError(INVALID_PARAMS, "Web view entry escapes package") from exc
            if not html_path.is_file():
                raise ExtensionError(INVALID_PARAMS, "Web view entry is missing")
            if html_path.stat().st_size > 16 * 1024 * 1024:
                raise ExtensionError(INVALID_PARAMS, "Web view entry too large")
            return {
                "kind": "web",
                "extension": {"id": ident, "name": manifest["name"], "version": manifest["version"]},
                "view": {"id": view_id, "title": descriptor["title"], "kind": "web"},
                "html": html_path.read_text(encoding="utf-8"),
                "state": None,
            }
        host, manifest = self._host_for(ident)
        return self._render_view(host, ident, manifest, view_id, state)

    def action(
        self,
        ident: str,
        view_id: str,
        action: str,
        values: Any = None,
        state: Any = None,
    ) -> dict[str, Any]:
        if not isinstance(action, str) or not action or len(action) > 128:
            raise ExtensionError(INVALID_PARAMS, "Invalid view action")
        try:
            parsed_values = validate_values(values)
            validate_state(state)
        except ValueError as exc:
            raise ExtensionError(INVALID_PARAMS, str(exc)) from None
        host, manifest = self._host_for(ident)
        descriptor = self._view_descriptor(manifest, view_id)
        if descriptor.get("kind") == "web":
            raise ExtensionError(INVALID_PARAMS, "Web views handle actions in their own page")
        result = host.request(
            "view/action",
            {"view": view_id, "action": action, "values": parsed_values, "state": state},
        )
        next_state = state
        if isinstance(result, dict) and "state" in result:
            try:
                next_state = validate_state(result["state"])
            except ValueError as exc:
                raise ExtensionError(INVALID_PARAMS, str(exc)) from None
        return self._render_view(host, ident, manifest, view_id, next_state)

    def command(self, ident: str, command: str, args: Any = None) -> Any:
        if not isinstance(command, str) or not command:
            raise ExtensionError(INVALID_PARAMS, "Invalid command")
        if args is not None and not isinstance(args, dict):
            raise ExtensionError(INVALID_PARAMS, "Command args must be an object")
        host, manifest = self._host_for(ident)
        commands = (manifest.get("contributes") or {}).get("commands", [])
        if not any(item["id"] == command for item in commands):
            raise ExtensionError(INVALID_PARAMS, f"Unknown extension command: {command}")
        return host.request("command/execute", {"command": command, "args": args or {}})

    def invoke(self, ident: str, method: str, params: Any = None) -> Any:
        if not isinstance(method, str) or not method or len(method) > 128:
            raise ExtensionError(INVALID_PARAMS, "Invalid runtime method")
        if params is not None and not isinstance(params, dict):
            raise ExtensionError(INVALID_PARAMS, "Runtime params must be an object")
        host, _manifest = self._host_for(ident)
        return host.request("rpc/call", {"method": method, "params": params or {}})
