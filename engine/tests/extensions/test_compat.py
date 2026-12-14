from __future__ import annotations

import hashlib
import json
import zipfile
from pathlib import Path

import pytest

from gamepilot import __version__
from gamepilot.core.extensions import Extensions
from gamepilot.core.extensions.archive import parse_manifest
from gamepilot.core.extensions.compat import check_engines, is_compatible, parse_requirement, parse_version


def package(tmp_path: Path, engines: dict | None) -> Path:
    files = {"ui/index.html": b"<!doctype html><title>test</title>"}
    manifest = {
        "schemaVersion": 2,
        "id": "compat-tool",
        "name": "Compat tool",
        "version": "1.0.0",
        "apiVersion": 1,
        "permissions": [],
        "panels": [
            {
                "id": "main",
                "title": "Test",
                "renderer": "web",
                "entry": "ui/index.html",
                "location": "center",
            }
        ],
        "commands": [{"id": "open", "title": "Open", "panel": "main"}],
        "checksums": {path: hashlib.sha256(data).hexdigest() for path, data in files.items()},
    }
    if engines is not None:
        manifest["engines"] = engines
    source = tmp_path / "compat.zip"
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr("extension.json", json.dumps(manifest))
        for path, data in files.items():
            archive.writestr(path, data)
    return source


@pytest.mark.parametrize(
    ("requirement", "expected"),
    [
        (">=0.1.0", True),
        (">=0.2.0", False),
        ("0.1.2", True),
        ("=0.1.2", True),
        ("^0.1.0", True),
        ("^0.2.0", False),
        ("~0.1.0", True),
        ("~0.2.0", False),
        ("^0.0.3", False),
        ("~0.0.2", False),
        (">=0.1.0 <0.2.0", True),
        (">=0.1.0,<0.2.0", True),
        (">=0.2.0 || 0.1.2", True),
        ("*", True),
    ],
)
def test_engine_requirements(requirement: str, expected: bool) -> None:
    assert is_compatible(requirement, "0.1.2") is expected


@pytest.mark.parametrize("requirement", ["", ">=0.1", "banana", ">=0.1.0 garbage", ">", "0.1.2||", ">=*"])
def test_engine_requirement_rejects_invalid_syntax(requirement: str) -> None:
    with pytest.raises(ValueError):
        parse_requirement(requirement)


def test_host_version_is_semver() -> None:
    assert parse_version(__version__) == parse_version("0.1.2")


def test_manifest_validates_engine_range_and_install_checks_host(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    compatible = package(tmp_path, {"gamepilot": ">=0.1.0"})
    manager.install(compatible)
    assert manager.list()["extensions"][0]["id"] == "compat-tool"

    incompatible = package(tmp_path, {"gamepilot": ">=9.0.0"})
    with pytest.raises(ValueError, match="当前版本"):
        manager.install(incompatible)
    assert len(manager.list()["extensions"]) == 1


def test_manifest_rejects_invalid_engine_range(tmp_path: Path) -> None:
    raw = package(tmp_path, {"gamepilot": "not-a-range"})
    with zipfile.ZipFile(raw) as archive:
        data = archive.read("extension.json")
    with pytest.raises(ValueError, match="engines"):
        parse_manifest(data)


def test_check_engines_accepts_missing_and_rejects_old_host() -> None:
    check_engines({}, "0.1.2")
    with pytest.raises(ValueError, match="当前版本"):
        check_engines({"engines": {"gamepilot": ">=0.2.0"}}, "0.1.2")


def test_enable_rejects_installed_extension_for_newer_host(tmp_path: Path) -> None:
    manager = Extensions(tmp_path / "installed")
    manager.install(package(tmp_path, {"gamepilot": ">=0.1.0"}))
    manager.set_enabled("compat-tool", False)
    manifest_path = Path(manager.list()["extensions"][0]["path"]) / "extension.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["engines"]["gamepilot"] = ">=9.0.0"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError, match="当前版本"):
        manager.set_enabled("compat-tool", True)
