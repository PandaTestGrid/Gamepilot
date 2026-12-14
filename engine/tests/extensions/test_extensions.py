from __future__ import annotations

import hashlib
import json
import stat
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from gamepilot.core.extensions import Extensions, archive
from gamepilot.core.model_components.archive import parse_manifest as parse_model


class Models:
    def __init__(self):
        self.components = []
        self.calls = []
        self.fail = False

    def list(self):
        return {"components": self.components}

    def install(self, source):
        if self.fail:
            raise ValueError("nested install failed")
        with zipfile.ZipFile(source) as z:
            manifest = parse_model(z.read("manifest.json"))
        self.components.append({"id": manifest["id"]})

    def remove(self, component):
        self.components = [c for c in self.components if c["id"] != component]

    def infer(self, component, input, timeout_ms, cancel_event):
        self.calls.append(component)
        if input.get("wait"):
            while not cancel_event.is_set():
                time.sleep(0.01)
            raise RuntimeError("cancelled")
        return {"ok": True, "input": input}


def package(tmp_path, changes=None, extra=None, nested=False):
    files = {"data/package.txt": b"host-view package data"}
    manifest = {
        "schemaVersion": 1,
        "id": "test-tool",
        "name": "Test tool",
        "version": "1.0",
        "permissions": ["storage", "model.infer"],
        "panels": [{"id": "main", "title": "Test", "view": "douzero.assistant.v1", "location": "right"}],
        "commands": [{"id": "open", "title": "Open", "panel": "main"}],
    }
    if nested:
        component = {
            "schemaVersion": 1,
            "id": "echo",
            "name": "Echo",
            "version": "1.0",
            "platform": "win32",
            "arch": "x86_64",
            "runtime": "python-stdio",
            "entry": "worker.py",
            "python": "runtime/python.exe",
            "models": [{"id": "echo", "name": "Echo"}],
            "checksums": {"worker.py": "0" * 64, "runtime/python.exe": "0" * 64},
        }
        source = tmp_path / "nested.zip"
        with zipfile.ZipFile(source, "w") as z:
            z.writestr("manifest.json", json.dumps(component))
        files["component.zip"] = source.read_bytes()
        manifest.update(component="component.zip", modelComponent="echo")
    files.update(extra or {})
    manifest["checksums"] = {p: hashlib.sha256(data).hexdigest() for p, data in files.items()}
    manifest.update(changes or {})
    source = tmp_path / "tool.zip"
    with zipfile.ZipFile(source, "w") as z:
        z.writestr("extension.json", json.dumps(manifest))
        for path, data in files.items():
            z.writestr(path, data)
    return source


@pytest.fixture
def manager(tmp_path):
    return Extensions(tmp_path / "installed", Models())


def test_rollback_restores_previous_package_and_component(manager, tmp_path):
    manager.install(package(tmp_path, {"version": "1.0"}, nested=True))
    manager.install(package(tmp_path, {"version": "2.0"}, nested=True))
    entry = manager.list()["extensions"][0]
    assert entry["version"] == "2.0" and entry["previousVersion"] == "1.0"
    result = manager.rollback("test-tool")
    assert result["version"] == "1.0" and result["previousVersion"] == "2.0"
    entry = manager.list()["extensions"][0]
    assert entry["version"] == "1.0" and entry["previousVersion"] == "2.0"
    result = manager.rollback("test-tool")
    assert result["version"] == "2.0" and result["previousVersion"] == "1.0"


def test_rollback_requires_previous_version(manager, tmp_path):
    manager.install(package(tmp_path, {"version": "1.0"}))
    with pytest.raises(ValueError, match="没有可回滚的版本"):
        manager.rollback("test-tool")


def test_rollback_component_failure_keeps_current(manager, tmp_path):
    manager.install(package(tmp_path, {"version": "1.0"}, nested=True))
    manager.install(package(tmp_path, {"version": "2.0"}, nested=True))
    manager._models.fail = True
    with pytest.raises(ValueError, match="nested install failed"):
        manager.rollback("test-tool")
    entry = manager.list()["extensions"][0]
    assert entry["version"] == "2.0"


def test_install_panel_config_enable_persistence(manager, tmp_path):
    events = []
    manager.install(package(tmp_path), events.append)
    assert events[-1]["state"] == "ready"
    listing = manager.list()["extensions"]
    assert listing[0]["id"] == "test-tool" and listing[0]["enabled"]
    assert "checksums" not in listing[0]
    panel = manager.read_panel("test-tool", "main")
    assert panel["renderer"] == "host" and panel["html"] == ""
    assert panel["panel"]["location"] == "right"
    assert manager.get_config("test-tool") == {}
    assert manager.set_config("test-tool", {"value": "你好"}) == {"value": "你好"}
    assert Extensions(manager.root, Models()).get_config("test-tool")["value"] == "你好"
    manager.set_enabled("test-tool", False)
    assert not Extensions(manager.root, Models()).list()["extensions"][0]["enabled"]
    with pytest.raises(PermissionError, match="disabled"):
        manager.read_panel("test-tool", "main")
    with pytest.raises(PermissionError):
        manager.get_config("test-tool")
    manager.remove("test-tool")
    assert manager.list()["extensions"] == []


def test_schema_v2_web_panel_is_served_as_html(manager, tmp_path):
    source = package(
        tmp_path,
        {
            "schemaVersion": 2,
            "apiVersion": 1,
            "engines": {"gamepilot": ">=0.1.0"},
            "platforms": ["macos-arm64"],
            "panels": [
                {
                    "id": "main",
                    "title": "Web tool",
                    "renderer": "web",
                    "entry": "ui/index.html",
                    "location": "center",
                }
            ],
        },
        extra={"ui/index.html": b"<!doctype html><title>Web tool</title>"},
    )
    manager.install(source)
    panel = manager.read_panel("test-tool", "main")
    assert panel["renderer"] == "web"
    assert panel["html"].startswith("<!doctype html>")
    assert panel["extension"] == {"id": "test-tool", "name": "Test tool", "version": "1.0", "apiVersion": 1}


@pytest.mark.parametrize(
    "changes",
    [
        {"schemaVersion": 2},
        {"schemaVersion": 2, "apiVersion": 2},
        {"schemaVersion": 2, "apiVersion": 1, "platforms": ["ios-arm64"]},
        {"schemaVersion": 2, "apiVersion": 1, "platforms": ["macos-arm64", "macos-arm64"]},
        {"schemaVersion": 2, "apiVersion": 1, "engines": {"other": "1"}},
        {"schemaVersion": 2, "apiVersion": 1, "unknown": True},
    ],
)
def test_schema_v2_manifest_limits(manager, tmp_path, changes):
    with pytest.raises(ValueError):
        manager.install(package(tmp_path, changes))


def test_install_rejects_platform_mismatch(manager, tmp_path):
    source = package(
        tmp_path,
        {
            "schemaVersion": 2,
            "apiVersion": 1,
            "engines": {"gamepilot": ">=0.1.0"},
            "platforms": ["windows-x64"],
            "panels": [
                {
                    "id": "main",
                    "title": "Test",
                    "renderer": "host",
                    "view": "douzero.assistant.v1",
                    "location": "right",
                }
            ],
        },
    )
    with pytest.raises(ValueError, match="不支持当前平台"):
        manager.install(source)
    assert manager.list()["extensions"] == []


def test_schema_v2_web_panel_requires_hashed_html(manager, tmp_path):
    source = package(
        tmp_path,
        {
            "schemaVersion": 2,
            "apiVersion": 1,
            "panels": [
                {
                    "id": "main",
                    "title": "Web tool",
                    "renderer": "web",
                    "entry": "ui/missing.html",
                    "location": "center",
                }
            ],
        },
    )
    with pytest.raises(ValueError):
        manager.install(source)


@pytest.mark.parametrize("path", ["../escape", "/escape", "C:/escape", "foo\\bar", "NUL.txt", "ui/a:ads"])
def test_paths(manager, tmp_path, path):
    with pytest.raises(ValueError):
        manager.install(package(tmp_path, extra={path: b"evil"}))
    assert manager.list()["extensions"] == []
    assert not list(manager.root.glob(".staging-*"))


@pytest.mark.parametrize(
    "changes",
    [
        {"schemaVersion": True},
        {"id": "Bad"},
        {"permissions": ["network"]},
        {"permissions": ["storage", "storage"]},
        {"commands": [{"id": "bad", "title": "Bad", "panel": "absent"}]},
        {"panels": []},
        {"checksums": {}},
        {"modelComponent": "echo", "permissions": []},
        {"extra": 1},
    ],
)
def test_manifest(manager, tmp_path, changes):
    with pytest.raises(ValueError):
        manager.install(package(tmp_path, changes))


def test_hash_and_link_limits(manager, tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="checksum"):
        manager.install(package(tmp_path, {"checksums": {"data/package.txt": "0" * 64}}))
    source = package(tmp_path)
    with zipfile.ZipFile(source, "a") as z:
        entry = zipfile.ZipInfo("link")
        entry.create_system = 3
        entry.external_attr = (stat.S_IFLNK | 0o777) << 16
        z.writestr(entry, "ui/index.html")
    with pytest.raises(ValueError, match="links"):
        manager.install(source)
    monkeypatch.setattr(archive, "MAX_FILES", 1)
    with pytest.raises(ValueError, match="Too many"):
        manager.install(package(tmp_path))
    monkeypatch.setattr(archive, "MAX_FILES", 100)
    monkeypatch.setattr(archive, "MAX_TOTAL_BYTES", 2)
    with pytest.raises(ValueError, match="contents too large"):
        manager.install(package(tmp_path))


def test_nested_infer_ownership_and_disable(manager, tmp_path):
    manager.install(package(tmp_path, nested=True))
    assert manager.infer("test-tool", {"a": 1}) == {"ok": True, "input": {"a": 1}}
    assert manager._models.calls == ["echo"]
    with ThreadPoolExecutor() as pool:
        future = pool.submit(manager.infer, "test-tool", {"wait": True})
        time.sleep(0.05)
        manager.set_enabled("test-tool", False)
        with pytest.raises(RuntimeError, match="cancelled"):
            future.result(timeout=2)
    with pytest.raises(PermissionError):
        manager.infer("test-tool", {})
    manager.remove("test-tool")
    assert manager._models.components == [{"id": "echo"}]


def test_nested_failure_rolls_back_and_shared_not_reinstalled(manager, tmp_path):
    manager.install(package(tmp_path))
    manager._models.fail = True
    with pytest.raises(ValueError, match="nested install"):
        manager.install(package(tmp_path, {"version": "2.0"}, nested=True))
    assert manager.list()["extensions"][0]["version"] == "1.0"
    manager._models.components = [{"id": "echo"}]
    manager.install(package(tmp_path, {"version": "2.0"}, nested=True))
    assert manager.list()["extensions"][0]["version"] == "2.0"
    assert manager._models.components == [{"id": "echo"}]


def test_permission_config_and_panel_tamper(manager, tmp_path):
    manager.install(package(tmp_path, {"permissions": []}))
    with pytest.raises(PermissionError, match="storage"):
        manager.set_config("test-tool", {})
    with pytest.raises(PermissionError, match=r"model\.infer"):
        manager.infer("test-tool", {})
    manager.install(package(tmp_path))
    with pytest.raises(ValueError):
        manager.set_config("test-tool", {"bad": float("nan")})
    with pytest.raises(ValueError, match="too large"):
        manager.set_config("test-tool", {"large": "x" * (1024**2)})
    with pytest.raises(ValueError, match="Unknown"):
        manager.read_panel("test-tool", "absent")
    manifest_path = manager.root / "test-tool" / "1.0" / "extension.json"
    legacy = json.loads(manifest_path.read_text())
    legacy["panels"] = [{"id": "main", "title": "Legacy", "entry": "absent.html", "location": "right"}]
    manifest_path.write_text(json.dumps(legacy))
    with pytest.raises(ValueError, match="Invalid panel descriptor"):
        manager.read_panel("test-tool", "main")
    with pytest.raises(ValueError, match="no HTTP"):
        manager.install("https://example.test/tool.zip")


def test_atomic_extension_publish_failure(manager, tmp_path, monkeypatch):
    manager.install(package(tmp_path))
    old = (manager.root / "test-tool" / "1.0" / "extension.json").read_bytes()
    original = Path.replace

    def replace(self, target):
        if self.name.startswith(".metadata-"):
            raise OSError("metadata failure")
        return original(self, target)

    monkeypatch.setattr(Path, "replace", replace)
    with pytest.raises(OSError, match="metadata"):
        manager.install(package(tmp_path, {"name": "Changed"}))
    assert (manager.root / "test-tool" / "1.0" / "extension.json").read_bytes() == old
