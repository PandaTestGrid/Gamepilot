"""Installed extension lifecycle, permission boundary and scoped JSON storage."""

from __future__ import annotations

import contextlib
import json
import shutil
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path

from ...config import config_dir
from ..model_components import MODEL_COMPONENTS
from ..model_components.archive import component_id, token
from ..model_components.archive import parse_manifest as parse_component
from ..model_components.manager import ModelComponents
from .archive import MAX_PANEL_HTML_BYTES, current_platform, extract, parse_manifest
from .compat import check_engines
from .perf import PERF_CONTROL, PERF_METHODS
from .views import HOST_PANEL_VIEWS
from .vision_methods import VISION_EXPENSIVE, VISION_METHODS

MAX_CONFIG_BYTES = 1024 * 1024


class _Cancellation:
    def __init__(self, local, external):
        self.local, self.external = local, external

    def is_set(self):
        return self.local.is_set() or bool(self.external is not None and self.external.is_set())


class Extensions:
    def __init__(self, root: Path | None = None, models=None):
        self._root = root
        self._models = models if models is not None else MODEL_COMPONENTS
        self._lock = threading.RLock()
        self._calls: dict[str, set[threading.Event]] = {}
        self._shutdown = False
        self._vision = None
        self._perf = None
        self._input = None
        self._input_busy: set[str] = set()
        self._vision_busy: set[str] = set()

    @property
    def root(self):
        return self._root if self._root is not None else Path(config_dir()) / "extensions"

    def _base(self, ident):
        base = self.root / component_id(ident)
        if base.is_symlink():
            raise ValueError("Extension directory cannot be a link")
        return base

    def _read_version(self, base, ident, version):
        package = base / token(version)
        if package.is_symlink() or not package.is_dir():
            raise ValueError("Extension package does not exist")
        manifest = parse_manifest((package / "extension.json").read_bytes())
        if manifest["id"] != ident or manifest["version"] != version:
            raise ValueError("Invalid extension metadata")
        return package, manifest

    def _read(self, ident):
        base = self._base(ident)
        metadata = json.loads((base / "current.json").read_text(encoding="utf-8"))
        package, manifest = self._read_version(base, ident, metadata.get("version"))
        if type(metadata.get("enabled")) is not bool:
            raise ValueError("Invalid extension metadata")
        return package, manifest, metadata

    @staticmethod
    def _atomic(path, data):
        temporary = path.parent / (".metadata-" + uuid.uuid4().hex)
        try:
            temporary.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)

    def list(self):
        with self._lock:
            self._migrate_legacy()
            extensions = []
            if self.root.exists():
                for base in sorted(self.root.iterdir()):
                    if not base.is_dir() or base.name.startswith("."):
                        continue
                    try:
                        package, manifest, metadata = self._read(base.name)
                        public = {k: v for k, v in manifest.items() if k not in {"checksums", "component"}}
                        entry = {
                            **public,
                            "enabled": metadata["enabled"],
                            "installed": True,
                            "path": str(package.resolve()),
                        }
                        previous = metadata.get("previousVersion")
                        if isinstance(previous, str):
                            try:
                                if (base / token(previous)).is_dir():
                                    entry["previousVersion"] = previous
                            except ValueError:
                                pass
                        extensions.append(entry)
                    except (OSError, ValueError, KeyError, TypeError):
                        continue
            return {"extensions": extensions, "root": str(self.root.resolve())}

    def _migrate_legacy(self) -> None:
        """把早期 id `happyperf` 的安装和数据迁到 `perfdeck`，避免面板重复、历史丢失。"""
        legacy, current = self.root / "happyperf", self.root / "perfdeck"
        if legacy.is_dir() and current.is_dir():
            shutil.rmtree(legacy, ignore_errors=True)
        perf = Path(config_dir()) / "perf"
        old_data, new_data = perf / "happyperf", perf / "perfdeck"
        if old_data.is_dir() and not new_data.exists():
            try:
                old_data.rename(new_data)
            except OSError:
                with contextlib.suppress(OSError):
                    shutil.copytree(old_data, new_data, dirs_exist_ok=True)
                    shutil.rmtree(old_data, ignore_errors=True)

    def install(self, source, callback=None):
        source = ModelComponents._source(source)
        self.root.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".staging-", dir=self.root))
        try:
            if callback:
                callback({"state": "installing", "progress": 0, "stage": "validate"})
            manifest = extract(source, staging)
            platforms = manifest.get("platforms")
            if platforms and current_platform() not in platforms:
                raise ValueError(f"扩展不支持当前平台（需要 {', '.join(platforms)}）")
            check_engines(manifest)
            ident = manifest["id"]
            nested = None
            if "component" in manifest:
                nested = staging / manifest["component"]
                with zipfile.ZipFile(nested) as archive:
                    info = archive.getinfo("manifest.json")
                    if info.file_size > 1024 * 1024:
                        raise ValueError("Nested manifest too large")
                    component = parse_component(archive.read(info))
                if component["id"] != manifest["modelComponent"]:
                    raise ValueError("Nested model component id mismatch")
            with self._lock:
                if self._shutdown:
                    raise RuntimeError("Extensions shut down")
                base = self._base(ident)
                base.mkdir(exist_ok=True)
                previous = None
                if (base / "current.json").exists():
                    _, _, previous = self._read(ident)
                self._revoke(ident)
                target = base / manifest["version"]
                backup = base / (".backup-" + uuid.uuid4().hex)
                existed = target.exists()
                published = False
                owned = (
                    previous.get("ownedComponent")
                    if previous and previous.get("ownedComponent") == manifest.get("modelComponent")
                    else None
                )
                newly_installed = None
                try:
                    if existed:
                        target.replace(backup)
                    staging.replace(target)
                    published = True
                    if nested is not None:
                        existing_ids = {c["id"] for c in self._models.list()["components"]}
                        # Shared/preexisting packages must not be upgraded or removed by an extension.
                        if manifest["modelComponent"] not in existing_ids:
                            self._models.install(target / manifest["component"])
                            owned = manifest["modelComponent"]
                            newly_installed = owned
                        elif owned == manifest["modelComponent"]:
                            # 这个组件是本扩展装的：升级扩展时允许一起升级；共享组件仍然不动。
                            self._models.install(target / manifest["component"])
                    elif manifest.get("modelComponent") and manifest["modelComponent"] not in {
                        c["id"] for c in self._models.list()["components"]
                    }:
                        raise ValueError("Required model component is not installed")
                    metadata = {
                        "version": manifest["version"],
                        "enabled": previous["enabled"] if previous else True,
                        "installedAt": time.time(),
                        "ownedComponent": owned,
                    }
                    if previous and previous["version"] != manifest["version"]:
                        metadata["previousVersion"] = previous["version"]
                        metadata["previousOwnedComponent"] = previous.get("ownedComponent")
                    elif previous and "previousVersion" in previous:
                        metadata["previousVersion"] = previous["previousVersion"]
                        if "previousOwnedComponent" in previous:
                            metadata["previousOwnedComponent"] = previous["previousOwnedComponent"]
                    self._atomic(base / "current.json", metadata)
                except BaseException:
                    if newly_installed is not None:
                        with contextlib.suppress(Exception):
                            self._models.remove(newly_installed)
                    if published:
                        shutil.rmtree(target)
                    if existed and backup.exists():
                        backup.replace(target)
                    raise
                if backup.exists():
                    shutil.rmtree(backup)
            result = {
                "id": ident,
                "name": manifest["name"],
                "version": manifest["version"],
                "installed": True,
                "enabled": metadata["enabled"],
            }
            if callback:
                with contextlib.suppress(Exception):
                    callback({"state": "ready", "progress": 100, "stage": "complete", **result})
            return result
        finally:
            if staging.exists():
                shutil.rmtree(staging)

    def _revoke(self, ident):
        for event in self._calls.get(ident, ()):
            event.set()

    def set_enabled(self, ident, enabled):
        if type(enabled) is not bool:
            raise ValueError("enabled must be boolean")
        with self._lock:
            _package, manifest, metadata = self._read(ident)
            if enabled:
                check_engines(manifest)
            metadata["enabled"] = enabled
            self._atomic(self._base(ident) / "current.json", metadata)
            if not enabled:
                self._revoke(ident)
        if not enabled:
            self._stop_perf(ident)
        return {"id": ident, "enabled": enabled}

    def remove(self, ident):
        with self._lock:
            base = self._base(ident)
            self._revoke(ident)
            # Never remove model packages automatically: ownership may have become shared.
            if base.exists():
                shutil.rmtree(base)
        self._stop_perf(ident)
        return {"id": ident, "installed": False}

    def shutdown(self):
        with self._lock:
            self._shutdown = True
            for ident in self._calls:
                self._revoke(ident)
            vision = self._vision
            perf = self._perf
        if perf is not None:
            perf.shutdown()
        if vision is not None:
            vision.shutdown()

    def configure_vision(self, provider):
        with self._lock:
            if self._vision is not None and self._vision is not provider:
                raise RuntimeError("Vision provider already configured")
            self._vision = provider

    def configure_input(self, provider):
        """设备输入提供者（只会点击）。测试里会多次注册，允许后者替换前者。"""
        with self._lock:
            self._input = provider

    def configure_perf(self, provider):
        """性能采集代理。测试里会多次注册，允许后者替换前者。"""
        with self._lock:
            self._perf = provider

    def rollback(self, ident):
        with self._lock:
            base = self._base(ident)
            package, manifest, metadata = self._read(ident)
            previous_version = metadata.get("previousVersion")
            if not isinstance(previous_version, str) or not previous_version or previous_version == metadata["version"]:
                raise ValueError("没有可回滚的版本")
            previous_package, previous_manifest = self._read_version(base, ident, previous_version)
            platforms = previous_manifest.get("platforms")
            if platforms and current_platform() not in platforms:
                raise ValueError(f"扩展不支持当前平台（需要 {', '.join(platforms)}）")
            check_engines(previous_manifest)
            previous_owned = metadata.get("previousOwnedComponent")
            component = previous_manifest.get("modelComponent")
            existing = {item["id"] for item in self._models.list()["components"]}
            owned = None
            if component:
                if previous_owned is not None and previous_owned != component:
                    raise ValueError("Invalid extension metadata")
                nested = previous_manifest.get("component")
                source = previous_package / nested if isinstance(nested, str) else None
                owns_previous = previous_owned == component or (
                    previous_owned is None and metadata.get("ownedComponent") == component
                )
                if owns_previous or component not in existing:
                    if source is None or source.is_symlink() or not source.is_file():
                        raise ValueError("Required model component is not installed")
                    self._models.install(source)
                    owned = component
            self._revoke(ident)
            new_metadata = {
                "version": previous_version,
                "enabled": metadata["enabled"],
                "installedAt": time.time(),
                "ownedComponent": owned,
                "previousVersion": metadata["version"],
                "previousOwnedComponent": metadata.get("ownedComponent"),
            }
            try:
                self._atomic(base / "current.json", new_metadata)
            except BaseException:
                current_component = manifest.get("component")
                if (
                    owned is not None
                    and isinstance(current_component, str)
                    and manifest.get("modelComponent") == metadata.get("ownedComponent")
                ):
                    with contextlib.suppress(Exception):
                        self._models.install(package / current_component)
                raise
        self._stop_perf(ident)
        return {
            "id": ident,
            "name": previous_manifest["name"],
            "version": previous_version,
            "previousVersion": manifest["version"],
            "installed": True,
            "enabled": new_metadata["enabled"],
        }

    def _stop_perf(self, ident):
        provider = self._perf
        if provider is None:
            return
        with contextlib.suppress(Exception):
            provider.shutdown(ident)

    def perf(self, ident, method, payload, cancel_event=None):
        if method not in PERF_METHODS:
            raise ValueError("Unsupported extension perf method")
        permission = "perf.control" if method in PERF_CONTROL else "perf.read"
        with self._lock:
            _, manifest = self._allowed(ident, permission)
            component = manifest.get("modelComponent")
            provider = self._perf
        if not component:
            raise PermissionError("Extension has no performance component")
        if provider is None:
            raise RuntimeError("Performance service unavailable")
        return provider.call(ident, component, method, payload, cancel_event)

    def device(self, ident, method, payload, cancel_event=None):
        if method != "device.tap":
            raise ValueError("Unsupported extension device method")
        if not isinstance(payload, dict):
            raise ValueError("Device parameters must be an object")
        local = threading.Event()
        with self._lock:
            self._allowed(ident, "device.input")
            if self._input is None:
                raise RuntimeError("Extension device input unavailable")
            if ident in self._input_busy:
                raise RuntimeError("Extension device input is busy")
            self._input_busy.add(ident)
            self._calls.setdefault(ident, set()).add(local)
            provider = self._input
        cancel = _Cancellation(local, cancel_event)
        try:
            if cancel.is_set():
                raise RuntimeError("Extension device input cancelled")
            return provider.tap(payload, cancel)
        finally:
            with self._lock:
                self._calls[ident].discard(local)
                self._input_busy.discard(ident)

    def vision(self, ident, method, payload, cancel_event=None):
        if method not in VISION_METHODS:
            raise ValueError("Unsupported extension vision method")
        if not isinstance(payload, dict):
            raise ValueError("Vision parameters must be an object")
        local = threading.Event()
        expensive = method in VISION_EXPENSIVE
        with self._lock:
            package, _ = self._allowed(ident, "vision.read")
            if self._vision is None:
                raise RuntimeError("Extension vision unavailable")
            if expensive and ident in self._vision_busy:
                raise RuntimeError("Extension vision is busy")
            if expensive:
                self._vision_busy.add(ident)
            self._calls.setdefault(ident, set()).add(local)
            provider = self._vision
        cancel = _Cancellation(local, cancel_event)
        try:
            if cancel.is_set():
                raise RuntimeError("Extension vision cancelled")
            if method in {"vision.models", "vision.devices"}:
                if payload:
                    raise ValueError("Listing vision methods accept no parameters")
                result = provider.models() if method == "vision.models" else provider.devices()
            elif method == "vision.capture":
                result = provider.capture(payload, cancel)
            elif method == "vision.matchTemplates":
                result = provider.match_templates(payload, cancel)
            elif method == "vision.chess":
                # 模型随扩展包分发：约定放在包内 models/chessboard.onnx。
                result = provider.chess(payload, cancel, extension_dir=package)
            elif method == "vision.gomoku":
                result = provider.gomoku(payload, cancel)
            elif method == "vision.go":
                result = provider.go(payload, cancel)
            elif method == "vision.detectClassify":
                result = provider.detect_classify(payload, cancel)
            elif method == "vision.classify":
                result = provider.classify(payload, cancel)
            else:
                result = provider.detect(payload, cancel)
            if cancel.is_set():
                raise RuntimeError("Extension vision cancelled")
            return result
        finally:
            with self._lock:
                self._calls[ident].discard(local)
                if expensive:
                    self._vision_busy.discard(ident)

    def _allowed(self, ident, permission=None):
        if self._shutdown:
            raise RuntimeError("Extensions shut down")
        package, manifest, metadata = self._read(ident)
        if not metadata["enabled"]:
            raise PermissionError("Extension is disabled")
        if permission is not None and permission not in manifest["permissions"]:
            raise PermissionError(f"Extension lacks {permission} permission")
        return package, manifest

    def read_panel(self, ident, panel_id):
        with self._lock:
            package, manifest = self._allowed(ident)
            panel = next((p for p in manifest["panels"] if p["id"] == panel_id), None)
            if panel is None:
                raise ValueError("Unknown extension panel")
            renderer = panel.get("renderer", "host")
            if renderer == "host":
                if "entry" in panel or panel.get("view") not in HOST_PANEL_VIEWS:
                    raise ValueError("Unsupported host panel")
                html = ""
            elif renderer == "web":
                html = self._read_panel_html(package, panel["entry"])
            else:
                raise ValueError("Unsupported extension renderer")
            extension = {k: manifest[k] for k in ("id", "name", "version")}
            if "apiVersion" in manifest:
                extension["apiVersion"] = manifest["apiVersion"]
            return {
                "renderer": renderer,
                "html": html,
                "panel": panel,
                "extension": extension,
                "permissions": manifest["permissions"],
            }

    @staticmethod
    def _read_panel_html(package, entry):
        root = package.resolve()
        path = (package / entry).resolve()
        try:
            path.relative_to(root)
        except ValueError as exc:
            raise ValueError("Extension panel path escapes package") from exc
        if path.is_symlink() or not path.is_file():
            raise ValueError("Extension panel entry is missing")
        if path.stat().st_size > MAX_PANEL_HTML_BYTES:
            raise ValueError("Extension panel HTML too large")
        return path.read_text(encoding="utf-8")

    def infer(self, ident, input, timeout_ms=30000, cancel_event=None):
        local = threading.Event()
        with self._lock:
            _, manifest = self._allowed(ident, "model.infer")
            component = manifest.get("modelComponent")
            if not component:
                raise PermissionError("Extension has no allowed model component")
            self._calls.setdefault(ident, set()).add(local)
        try:
            result = self._models.infer(component, input, timeout_ms, _Cancellation(local, cancel_event))
            if _Cancellation(local, cancel_event).is_set():
                raise RuntimeError("Extension inference cancelled")
            return result
        finally:
            with self._lock:
                self._calls[ident].discard(local)

    def get_config(self, ident):
        with self._lock:
            self._allowed(ident, "storage")
            path = self._base(ident) / "config.json"
            if not path.exists():
                return {}
            if path.is_symlink() or path.stat().st_size > MAX_CONFIG_BYTES:
                raise ValueError("Invalid extension config")
            config = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(config, dict):
                raise ValueError("Extension config must be an object")
            return config

    def set_config(self, ident, config):
        if not isinstance(config, dict):
            raise ValueError("Extension config must be an object")
        encoded = json.dumps(config, ensure_ascii=False, allow_nan=False).encode("utf-8")
        if len(encoded) > MAX_CONFIG_BYTES:
            raise ValueError("Extension config too large")
        with self._lock:
            self._allowed(ident, "storage")
            self._atomic(self._base(ident) / "config.json", config)
        return config

