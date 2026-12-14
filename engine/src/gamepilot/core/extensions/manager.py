"""Installed extension lifecycle, versions and panel access."""

from __future__ import annotations

import contextlib
import json
import re
import shutil
import tempfile
import threading
import time
import uuid
from pathlib import Path

from ...config import config_dir
from .archive import MAX_PANEL_HTML_BYTES, current_platform, extract, parse_manifest
from .compat import check_engines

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

    @property
    def root(self):
        return self._root if self._root is not None else Path(config_dir()) / "extensions"

    def _base(self, ident):
        base = self.root / _ident(ident)
        if base.is_symlink():
            raise ValueError("Extension directory cannot be a link")
        return base

    def _read_version(self, base, ident, version):
        package = base / _version(version)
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
            extensions = []
            if self.root.exists():
                for base in sorted(self.root.iterdir()):
                    if not base.is_dir() or base.name.startswith("."):
                        continue
                    try:
                        package, manifest, metadata = self._read(base.name)
                        public = {
                            k: v
                            for k, v in manifest.items()
                            if k not in {"checksums", "signature"}
                        }
                        entry = {
                            **public,
                            "enabled": metadata["enabled"],
                            "installed": True,
                            "path": str(package.resolve()),
                        }
                        previous = metadata.get("previousVersion")
                        if isinstance(previous, str) and (base / previous).is_dir():
                            entry["previousVersion"] = previous
                        extensions.append(entry)
                    except (OSError, ValueError, KeyError, TypeError):
                        continue
            return {"extensions": extensions, "root": str(self.root.resolve())}

    def install(self, source, callback=None):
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
                try:
                    if existed:
                        target.replace(backup)
                    staging.replace(target)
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
                "enabled": metadata["enabled"],
            }
            if callback:
                with contextlib.suppress(Exception):
                    callback({"state": "ready", "progress": 100, "stage": "complete", **result})
            return result
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

    def _revoke(self, ident):
        # Runtime cancellation hooks are connected in the runtime stage.
        return None

    def set_enabled(self, ident, enabled):
        if type(enabled) is not bool:
            raise ValueError("enabled must be boolean")
        with self._lock:
            _package, manifest, metadata = self._read(ident)
            if enabled:
                check_engines(manifest)
            metadata["enabled"] = enabled
            self._atomic(self._base(ident) / "current.json", metadata)
        return {"id": ident, "enabled": enabled}

    def remove(self, ident):
        with self._lock:
            base = self._base(ident)
            if base.exists():
                shutil.rmtree(base)
        return {"id": ident, "installed": False}

    def shutdown(self):
        with self._lock:
            self._shutdown = True

    def rollback(self, ident):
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

    def _allowed(self, ident, permission=None):
        if self._shutdown:
            raise RuntimeError("Extensions shut down")
        package, manifest, metadata = self._read(ident)
        if not metadata["enabled"]:
            raise PermissionError("Extension is disabled")
        if permission is not None and permission not in manifest["permissions"]:
            raise PermissionError(f"Extension lacks {permission} permission")
        return package, manifest

    def access(self, ident, permission=None):
        with self._lock:
            return self._allowed(ident, permission)[1]

    def storage_path(self, ident):
        with self._lock:
            self._allowed(ident)
            path = self._base(ident) / "storage.json"
            if path.is_symlink():
                raise ValueError("Extension storage cannot be a link")
            return path

    def read_panel(self, ident, panel_id):
        with self._lock:
            package, manifest = self._allowed(ident)
            panels = manifest.get("contributes", {}).get("panels", [])
            panel = next((p for p in panels if p["id"] == panel_id), None)
            if panel is None:
                raise ValueError("Unknown extension panel")
            html = self._read_panel_html(package, panel["entry"])
            return {
                "extension": {k: manifest[k] for k in ("id", "name", "version")},
                "panel": {"id": panel["id"], "title": panel["title"]},
                "html": html,
                "permissions": manifest["permissions"],
                "context": {"device": None},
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
