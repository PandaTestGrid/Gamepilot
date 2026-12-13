"""Local package lifecycle and per-component serialized inference."""

from __future__ import annotations

import contextlib
import json
import os
import platform
import shutil
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from ...config import config_dir
from .archive import component_id, extract, parse_manifest, token
from .worker import Worker


@dataclass
class _State:
    gate: Any = field(default_factory=threading.Lock)
    worker: Worker | None = None
    generation: int = 0
    paused: bool = False


def _host_platform() -> tuple[str, str]:
    """宿主平台/架构，与组件 manifest 的 `platform`/`arch` 对齐。"""
    os_name = "win32" if sys.platform == "win32" else sys.platform
    machine = platform.machine().lower()
    arch = {"amd64": "x86_64", "x86_64": "x86_64", "arm64": "arm64", "aarch64": "arm64"}.get(machine, machine)
    return os_name, arch


class ModelComponents:
    def __init__(self, root: Path | None = None):
        self._root = root
        self._guard = threading.RLock()
        self._mutation = threading.Lock()
        self._states: dict[str, _State] = {}
        self._shutdown = False

    @property
    def root(self) -> Path:
        return self._root if self._root is not None else Path(config_dir()) / "components" / "models"

    def _state(self, component: str) -> _State:
        component_id(component)
        with self._guard:
            return self._states.setdefault(component, _State())

    def _installed(self, component: str) -> tuple[Path, dict[str, Any]]:
        base = self.root / token(component)
        if base.is_symlink():
            raise ValueError("Component directory cannot be a link")
        current = json.loads((base / "current.json").read_text(encoding="utf-8"))
        version = token(current["version"])
        package = base / version
        if package.is_symlink():
            raise ValueError("Package directory cannot be a link")
        manifest = parse_manifest((package / "manifest.json").read_bytes())
        if manifest["id"] != component or manifest["version"] != version:
            raise ValueError("Installed metadata does not match manifest")
        return package, manifest

    def list(self) -> dict[str, Any]:
        components = []
        with self._mutation:
            if self.root.exists():
                for base in sorted(self.root.iterdir()):
                    if not base.is_dir() or base.name.startswith("."):
                        continue
                    try:
                        package, manifest = self._installed(base.name)
                        state = self._state(base.name)
                        size = sum(p.stat().st_size for p in package.rglob("*") if p.is_file())
                        components.append(
                            {
                                "id": manifest["id"],
                                "name": manifest["name"],
                                "version": manifest["version"],
                                "installed": True,
                                "running": bool(state.worker and state.worker.running),
                                "sizeBytes": size,
                                "path": str(package.resolve()),
                            }
                        )
                    except (OSError, ValueError, KeyError, TypeError):
                        continue
        return {"components": components, "root": str(self.root.resolve())}

    @staticmethod
    def _source(source: str | Path) -> Path:
        text = str(source)
        if text.lower().startswith("file:"):
            parsed = urlparse(text)
            if parsed.netloc not in ("", "localhost"):
                raise ValueError("Remote file URLs are not supported")
            text = unquote(parsed.path)
            if os.name == "nt" and len(text) > 2 and text[0] == "/" and text[2] == ":":
                text = text[1:]
        elif "://" in text:
            raise ValueError("Only local model package ZIPs are supported; no HTTP")
        path = Path(text).resolve(strict=True)
        if not path.is_file():
            raise ValueError("Model source must be a local ZIP file")
        return path

    def install(self, source: str | Path, callback: Callable[[dict[str, Any]], None] | None = None) -> dict[str, Any]:
        source_path = self._source(source)
        self.root.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".staging-", dir=self.root))
        try:
            if callback:
                callback({"state": "installing", "stage": "validate", "progress": 0})
            manifest = extract(source_path, staging)
            host_platform, host_arch = _host_platform()
            if (manifest["platform"], manifest["arch"]) != (host_platform, host_arch):
                raise ValueError(
                    f"该模型组件仅支持 {manifest['platform']}/{manifest['arch']}，"
                    f"当前系统为 {host_platform}/{host_arch}"
                )
            component, version = manifest["id"], manifest["version"]
            state = self._state(component)
            with self._mutation, self._exclusive(state):
                with self._guard:
                    if self._shutdown:
                        raise RuntimeError("Model components shut down")
                base = self.root / component
                if base.is_symlink():
                    raise ValueError("Component directory cannot be a link")
                base.mkdir(exist_ok=True)
                target = base / version
                backup = base / (".backup-" + uuid.uuid4().hex)
                metadata = base / (".current-" + uuid.uuid4().hex)
                had_target = target.exists()
                published = False
                try:
                    metadata.write_text(json.dumps({"version": version, "installedAt": time.time()}), encoding="utf-8")
                    if had_target:
                        target.replace(backup)
                    staging.replace(target)
                    published = True
                    metadata.replace(base / "current.json")
                except BaseException:
                    if published:
                        shutil.rmtree(target)
                    if had_target and backup.exists():
                        backup.replace(target)
                    raise
                finally:
                    metadata.unlink(missing_ok=True)
                if backup.exists():
                    shutil.rmtree(backup)
            result = {
                "id": component,
                "name": manifest["name"],
                "version": version,
                "installed": True,
                "path": str(target.resolve()),
            }
            if callback:
                # Notification failures cannot undo an already committed installation.
                with contextlib.suppress(Exception):
                    callback({"state": "ready", "stage": "complete", "progress": 100, **result})
            return result
        finally:
            if staging.exists():
                shutil.rmtree(staging)

    @contextlib.contextmanager
    def _exclusive(self, state: _State):
        with self._guard:
            state.paused = True
            state.generation += 1
            worker = state.worker
            state.worker = None
        try:
            if worker:
                worker.stop()
            # Keep the gate through mutation: no worker may outlive released files.
            with state.gate:
                yield
        finally:
            with self._guard:
                state.paused = False

    def _stop_state(self, state: _State) -> None:
        with self._exclusive(state):
            pass

    def stop(self, component: str) -> dict[str, Any]:
        state = self._state(component)
        with self._mutation:
            self._stop_state(state)
        return {"id": component, "running": False}

    def remove(self, component: str) -> dict[str, Any]:
        state = self._state(component)
        with self._mutation, self._exclusive(state):
            base = self.root / token(component)
            if base.is_symlink():
                raise ValueError("Component directory cannot be a link")
            if base.exists():
                shutil.rmtree(base)
        return {"id": component, "installed": False}

    def infer(
        self, component: str, payload: Any, timeout_ms: int = 30000, cancel_event: threading.Event | None = None
    ) -> Any:
        if type(timeout_ms) is not int or timeout_ms <= 0:
            raise ValueError("timeout_ms must be a positive integer")
        state = self._state(component)
        deadline = time.monotonic() + timeout_ms / 1000
        with self._guard:
            generation = state.generation
        while not state.gate.acquire(timeout=min(0.025, max(0, deadline - time.monotonic()))):
            self._check_request(state, generation, deadline, cancel_event)
        try:
            self._check_request(state, generation, deadline, cancel_event)
            with self._guard:
                self._check_request(state, generation, deadline, cancel_event)
                if state.worker is None or not state.worker.running:
                    if state.worker:
                        state.worker.stop()
                    package, manifest = self._installed(component)
                    state.worker = Worker(package, manifest)
                worker = state.worker
            return worker.request(component, payload, deadline, cancel_event)
        finally:
            state.gate.release()

    def _check_request(self, state: _State, generation: int, deadline: float, cancel: threading.Event | None) -> None:
        if cancel is not None and cancel.is_set():
            raise RuntimeError("Model inference cancelled")
        if self._shutdown or state.paused or state.generation != generation:
            raise RuntimeError("Model worker stopped")
        if time.monotonic() >= deadline:
            raise TimeoutError("Model inference timed out")

    def shutdown(self) -> None:
        with self._guard:
            self._shutdown = True
            states = list(self._states.values())
        with self._mutation:
            for state in states:
                self._stop_state(state)
