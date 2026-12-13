"""Component dispatch flag must never make the trainer exit during argument parsing."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

from gamepilot.core.yolo import yolo_trainer


@pytest.mark.parametrize("prefix", [[], ["--train"]])
def test_trainer_accepts_dispatch_flag_without_starting_training(tmp_path, capsys, prefix):
    missing = tmp_path / "missing.json"
    assert yolo_trainer.main([*prefix, "--job", str(missing)]) == 1
    assert "FileNotFoundError" in capsys.readouterr().out


def test_generated_component_entry_consumes_dispatch_flag(monkeypatch):
    import sys
    import types

    path = Path(__file__).resolve().parents[2] / "packaging" / "build_yolo_component.py"
    spec = importlib.util.spec_from_file_location("test_component_builder", path)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    calls = []
    worker = types.ModuleType("gamepilot.core.yolo.yolo_worker")
    worker.main = lambda: pytest.fail("inference mode selected")
    monkeypatch.setitem(sys.modules, "gamepilot.core.yolo.yolo_worker", worker)
    monkeypatch.setattr(yolo_trainer, "main", lambda args: calls.append(args) or 0)
    monkeypatch.setattr(sys, "argv", ["component.exe", "--train", "--job", "job.json"])
    # Bootstrap touches component environment only; the generated source is the real dispatch path.
    with pytest.raises(SystemExit) as raised:
        exec(module.ENTRY_TEMPLATE, {"__name__": "__main__", "__file__": str(path)})
    assert raised.value.code == 0
    assert calls == [["--job", "job.json"]]
