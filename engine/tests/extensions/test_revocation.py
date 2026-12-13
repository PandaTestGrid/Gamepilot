"""Extension permission revocation and cross-package transaction tests."""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from test_extensions import Models, package

from gamepilot.core.extensions import Extensions


@pytest.mark.parametrize("action", ["remove", "shutdown"])
def test_revokes_inflight(tmp_path, action):
    manager = Extensions(tmp_path / "installed", Models())
    manager.install(package(tmp_path, nested=True))
    with ThreadPoolExecutor() as pool:
        future = pool.submit(manager.infer, "test-tool", {"wait": True})
        time.sleep(0.05)
        if action == "remove":
            manager.remove("test-tool")
        else:
            manager.shutdown()
        with pytest.raises(RuntimeError, match="cancelled"):
            future.result(timeout=2)
    assert manager._models.components == [{"id": "echo"}]


def test_nested_install_removed_when_extension_commit_fails(tmp_path, monkeypatch):
    models = Models()
    manager = Extensions(tmp_path / "installed", models)
    original = Path.replace

    def replace(self, target):
        if self.name.startswith(".metadata-"):
            raise OSError("commit failure")
        return original(self, target)

    monkeypatch.setattr(Path, "replace", replace)
    with pytest.raises(OSError, match="commit failure"):
        manager.install(package(tmp_path, nested=True))
    assert manager.list()["extensions"] == []
    assert models.components == []
