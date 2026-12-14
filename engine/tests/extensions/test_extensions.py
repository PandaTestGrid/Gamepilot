from __future__ import annotations

import hashlib
import json
import zipfile
from pathlib import Path

import pytest

from gamepilot.core.extensions import Extensions
from gamepilot.core.extensions.archive import current_platform, parse_manifest


def package(
    tmp_path: Path,
    *,
    version: str = "1.0.0",
    ident: str = "test.tool",
    runtime: bool = True,
    manifest_updates: dict | None = None,
    files: dict[str, bytes] | None = None,
    name: str = "tool.zip",
) -> Path:
    files = files if files is not None else {
        "backend.py": b"print('ok')\n",
        "ui/index.html": b"<!doctype html><title>Test</title>",
    }
    manifest = {
        "manifestVersion": 1,
        "apiVersion": 1,
        "id": ident,
        "name": "Test Tool",
        "version": version,
        "engines": {"gamepilot": ">=0.2.0"},
        "platforms": [current_platform()],
        "permissions": ["storage"],
        "contributes": {
            "panels": [{"id": "main", "title": "Test", "entry": "ui/index.html"}],
        },
        "checksums": {path: hashlib.sha256(data).hexdigest() for path, data in files.items()},
    }
    if runtime:
        manifest["runtime"] = {"type": "python", "entry": "backend.py"}
        manifest["contributes"]["commands"] = [{"id": "refresh", "title": "Refresh"}]
        manifest["activationEvents"] = ["onStartup"]
    if manifest_updates:
        manifest.update(manifest_updates)
    source = tmp_path / name
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("extension.json", json.dumps(manifest))
        for path, data in files.items():
            archive.writestr(path, data)
    return source


def manifest_bytes(source: Path) -> bytes:
    with zipfile.ZipFile(source) as archive:
        return archive.read("extension.json")


def test_manifest_v1_accepts_the_contract_shape(tmp_path: Path) -> None:
    manifest = parse_manifest(manifest_bytes(package(tmp_path)))
    assert manifest["manifestVersion"] == 1
    assert manifest["apiVersion"] == 1
    assert manifest["runtime"] == {"type": "python", "entry": "backend.py"}
    assert manifest["contributes"]["panels"][0]["id"] == "main"


@pytest.mark.parametrize(
    "updates",
    [
        {"manifestVersion": 2},
        {"apiVersion": 2},
        {"schemaVersion": 1},
        {"renderer": "host"},
        {"permissions": ["model.infer"]},
        {"permissions": ["perf.read"]},
        {"platforms": ["windows-arm64"]},
        {"platforms": []},
        {"runtime": {"type": "node", "entry": "backend.py"}},
        {"runtime": {"type": "python", "entry": "backend.js"}},
        {"homepage": "http://example.com"},
        {"name": ""},
        {"version": "1.0.0-beta"},
    ],
)
def test_manifest_v1_rejects_old_or_invalid_fields(tmp_path: Path, updates: dict) -> None:
    with pytest.raises(ValueError):
        parse_manifest(manifest_bytes(package(tmp_path, manifest_updates=updates)))


def test_manifest_rejects_unknown_fields(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="manifest fields"):
        parse_manifest(manifest_bytes(package(tmp_path, manifest_updates={"extra": True})))


def test_commands_and_activation_require_runtime(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        parse_manifest(manifest_bytes(package(tmp_path, runtime=False, manifest_updates={
            "contributes": {"commands": [{"id": "refresh", "title": "Refresh"}]},
        })))
    with pytest.raises(ValueError):
        parse_manifest(manifest_bytes(package(tmp_path, runtime=False, manifest_updates={
            "activationEvents": ["onStartup"],
        })))


def test_panel_entry_must_be_hashed_html(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        parse_manifest(manifest_bytes(package(tmp_path, manifest_updates={
            "contributes": {"panels": [{"id": "main", "title": "Test", "entry": "ui/index.js"}]},
        })))
    files = {"ui/index.html": b"<!doctype html>"}
    manifest = parse_manifest(manifest_bytes(package(tmp_path, runtime=False, files=files)))
    manifest["checksums"] = {}
    with pytest.raises(ValueError):
        parse_manifest(json.dumps(manifest).encode())


def test_install_list_panel_and_remove(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    result = manager.install(package(tmp_path))
    assert result == {
        "id": "test.tool",
        "name": "Test Tool",
        "version": "1.0.0",
        "installed": True,
        "enabled": True,
    }
    listed = manager.list()["extensions"]
    assert len(listed) == 1
    assert listed[0]["id"] == "test.tool"
    assert listed[0]["runtime"] == {"type": "python", "entry": "backend.py"}
    assert "checksums" not in listed[0]
    panel = manager.read_panel("test.tool", "main")
    assert panel["extension"] == {"id": "test.tool", "name": "Test Tool", "version": "1.0.0"}
    assert panel["panel"] == {"id": "main", "title": "Test"}
    assert "Test" in panel["html"]
    assert panel["permissions"] == ["storage"]
    assert panel["context"] == {"device": None}
    manager.set_enabled("test.tool", False)
    with pytest.raises(PermissionError):
        manager.read_panel("test.tool", "main")
    manager.remove("test.tool")
    assert manager.list()["extensions"] == []


def test_install_update_and_rollback(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    manager.install(package(tmp_path, version="1.0.0"))
    manager.install(package(tmp_path, version="1.1.0"))
    entry = manager.list()["extensions"][0]
    assert entry["version"] == "1.1.0"
    assert entry["previousVersion"] == "1.0.0"
    result = manager.rollback("test.tool")
    assert result["version"] == "1.0.0"
    assert result["previousVersion"] == "1.1.0"
    assert manager.list()["extensions"][0]["version"] == "1.0.0"
    assert (tmp_path / "installed" / "test.tool" / "data").is_dir()


def test_install_rejects_platform_and_engine_mismatch(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    with pytest.raises(ValueError, match="平台"):
        manager.install(package(tmp_path, manifest_updates={"platforms": ["windows-x64" if current_platform() != "windows-x64" else "linux-x64"]}))
    with pytest.raises(ValueError, match="当前版本"):
        manager.install(package(tmp_path, manifest_updates={"engines": {"gamepilot": ">=9.0.0"}}))
    assert manager.list()["extensions"] == []


def test_install_rejects_bad_checksum(tmp_path: Path) -> None:
    files = {"ui/index.html": b"<!doctype html>"}
    source = package(tmp_path, runtime=False, files=files)
    with zipfile.ZipFile(source) as archive:
        manifest = json.loads(archive.read("extension.json"))
        manifest["checksums"]["ui/index.html"] = "0" * 64
    bad = tmp_path / "bad.zip"
    with zipfile.ZipFile(bad, "w") as archive:
        archive.writestr("extension.json", json.dumps(manifest))
        for path, data in files.items():
            archive.writestr(path, data)
    manager = Extensions(tmp_path / "installed")
    with pytest.raises(ValueError, match="checksum"):
        manager.install(bad)


def test_install_rejects_unknown_panel(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    manager.install(package(tmp_path))
    with pytest.raises(ValueError, match="Unknown extension panel"):
        manager.read_panel("test.tool", "missing")


def test_install_reports_progress_and_validates_source(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    events = []
    manager.install(package(tmp_path), callback=events.append)
    assert [event["state"] for event in events] == ["installing", "ready"]
    with pytest.raises(ValueError, match="does not exist"):
        manager.install(tmp_path / "missing.zip")
