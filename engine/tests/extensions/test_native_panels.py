from __future__ import annotations

import hashlib
import json
import zipfile

import pytest
from test_extensions import Models, package

from gamepilot.core.extensions import Extensions, archive
from gamepilot.core.extensions.views import HOST_PANEL_VIEWS

VIEWS = (
    "douzero.assistant.v1",
    "pikafish.assistant.v1",
    "gomoku.assistant.v1",
    "go.assistant.v1",
    "perfdeck.perf.v1",
)
VIEW = VIEWS[0]


def native_zip(tmp_path, changes=None, view=VIEW):
    old = package(tmp_path, nested=True)
    with zipfile.ZipFile(old) as source:
        manifest = json.loads(source.read("extension.json"))
        component = source.read("component.zip")
    manifest["permissions"] = ["model.infer", "storage", "vision.read"]
    manifest["panels"] = [{"id": "main", "title": "Assistant", "view": view, "location": "right"}]
    manifest["checksums"] = {"component.zip": hashlib.sha256(component).hexdigest()}
    manifest.update(changes or {})
    path = tmp_path / "native.zip"
    with zipfile.ZipFile(path, "w") as target:
        target.writestr("extension.json", json.dumps(manifest))
        target.writestr("component.zip", component)
    return path


def test_host_panel_views_registry_is_immutable():
    assert isinstance(HOST_PANEL_VIEWS, frozenset)
    assert frozenset(VIEWS) == HOST_PANEL_VIEWS


@pytest.mark.parametrize("view", VIEWS)
def test_native_install_has_no_html_and_returns_host_descriptor(tmp_path, view):
    models = Models()
    manager = Extensions(tmp_path / "installed", models)
    manager.install(native_zip(tmp_path, view=view))
    assert models.components == [{"id": "echo"}]
    assert manager.list()["extensions"][0]["panels"][0]["view"] == view
    result = manager.read_panel("test-tool", "main")
    assert result["renderer"] == "host"
    assert result["html"] == ""
    assert "entry" not in result["panel"]
    assert result["panel"]["view"] == view
    assert result["extension"]["id"] == "test-tool"
    assert result["permissions"] == ["model.infer", "storage", "vision.read"]
    manager.set_enabled("test-tool", False)
    with pytest.raises(PermissionError, match="disabled"):
        manager.read_panel("test-tool", "main")


@pytest.mark.parametrize(
    "panel",
    [
        {"id": "main", "title": "A", "entry": "index.html", "view": VIEW, "location": "right"},
        {"id": "main", "title": "A", "view": "custom.javascript.v1", "location": "right"},
        {"id": "main", "title": "A", "view": VIEW, "location": "right", "script": "evil.js"},
    ],
)
def test_native_rejects_unknown_mixed_or_extra_descriptors(tmp_path, panel):
    source = native_zip(tmp_path, {"panels": [panel]})
    with zipfile.ZipFile(source) as bundle, pytest.raises(ValueError):
        archive.parse_manifest(bundle.read("extension.json"))


def test_native_does_not_implicitly_grant_capabilities_and_verifies_component_hash(tmp_path):
    source = native_zip(tmp_path, {"permissions": ["model.infer"]})
    manager = Extensions(tmp_path / "a", Models())
    manager.install(source)
    with pytest.raises(PermissionError, match="storage"):
        manager.get_config("test-tool")
    with pytest.raises(PermissionError, match=r"vision\.read"):
        manager.vision("test-tool", "vision.models", {})
    source = native_zip(tmp_path, {"checksums": {"component.zip": "0" * 64}})
    with pytest.raises(ValueError, match=r"hash|checksum|Hash|Checksum"):
        Extensions(tmp_path / "b", Models()).install(source)


def test_legacy_webview_install_is_rejected(tmp_path):
    manager = Extensions(tmp_path / "installed", Models())
    source = package(
        tmp_path, {"panels": [{"id": "main", "title": "Legacy", "entry": "ui/index.html", "location": "right"}]}
    )
    with pytest.raises(ValueError, match="Legacy webview panels are unsupported"):
        manager.install(source)
