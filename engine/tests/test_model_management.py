"""模型元数据 / 删除：`yolo_component.model_details` + `yolo.models`/`yolo.status`/`model.remove`。"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot.core import yolo_component
from gamepilot.core.yolo import YOLO_MANAGER
from gamepilot.protocol import METHOD_MODEL_REMOVE, METHOD_YOLO_MODELS, METHOD_YOLO_STATUS
from gamepilot.rpc.stdio import RpcServer


def _write_model(directory: Path, name: str, *, metadata: dict[str, Any] | None = None) -> Path:
    path = directory / name
    path.write_bytes(b"0" * (2 * 1024 * 1024))  # 2MB：sizeMb 可断言
    if metadata is not None:
        meta_path = directory / f"{Path(name).stem}.json"
        meta_path.write_text(json.dumps(metadata, ensure_ascii=False), encoding="utf-8")
    return path


@pytest.fixture()
def models_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "models"
    directory.mkdir()
    # 开发态模型目录：没有组件时用 GAMEPILOT_YOLO_MODEL_DIR
    monkeypatch.setattr(yolo_component, "worker_exe", lambda: None)
    monkeypatch.setenv("GAMEPILOT_YOLO_MODEL_DIR", str(directory))
    _write_model(
        directory,
        "trained-1.pt",
        metadata={
            "modelType": "detect",
            "classes": ["enemy", "boss"],
            "metrics": {"mAP50": 0.62, "loss": 1.2},
            "base": "yolo11n.pt",
            "createdAt": "2026-10-27T12:00:00",
            "source": "trained",
            "parentModel": "model-20261027-1100.pt",
        },
    )
    _write_model(directory, "yoloe-11s-seg.pt")  # 无 json → 按文件名猜 yoloe
    _write_model(directory, "custom.pt")  # 无 json → 按文件名猜 detect
    return directory


def test_model_details_reads_metadata_and_guesses(models_dir: Path) -> None:
    details = yolo_component.model_details()
    assert set(details) == {"custom.pt", "trained-1.pt", "yoloe-11s-seg.pt"}

    trained = details["trained-1.pt"]
    assert trained["modelType"] == "detect"
    assert trained["classes"] == ["enemy", "boss"]
    assert trained["metrics"] == {"mAP50": 0.62, "loss": 1.2}
    assert trained["base"] == "yolo11n.pt"
    assert trained["createdAt"] == "2026-10-27T12:00:00"
    assert trained["source"] == "trained"
    assert trained["parent"] == "model-20261027-1100.pt", "增量训练来源链"
    assert trained["sizeMb"] == 2.0

    assert details["yoloe-11s-seg.pt"]["modelType"] == "yoloe"
    assert details["custom.pt"]["modelType"] == "detect"
    assert "classes" not in details["custom.pt"], "无 json 时不编造类别"


def test_remove_model_deletes_pt_and_json(models_dir: Path) -> None:
    remaining = yolo_component.remove_model("trained-1.pt")
    assert "trained-1.pt" not in remaining
    assert not (models_dir / "trained-1.pt").exists()
    assert not (models_dir / "trained-1.json").exists(), "同名元数据一起删"

    with pytest.raises(RuntimeError, match="模型不存在"):
        yolo_component.remove_model("trained-1.pt")
    with pytest.raises(ValueError, match="不合法"):
        yolo_component.remove_model("..\\evil.pt")


def _call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any]) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 3, "method": method, "params": params}))
    for line in out.getvalue().splitlines():
        message: dict[str, Any] = json.loads(line)
        if message.get("id") == 3:
            return message
    raise AssertionError(f"没有收到 {method} 的响应: {out.getvalue()!r}")


def test_rpc_models_details_status_and_remove(
    models_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))
    monkeypatch.setattr(yolo_component, "status", lambda: {})
    manager = YOLO_MANAGER
    monkeypatch.setattr(manager, "_model_selected", "trained-1.pt")

    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)

    models = _call(server, out, METHOD_YOLO_MODELS, {})
    assert "error" not in models, models
    assert models["result"]["model"] == "trained-1.pt"
    assert models["result"]["details"]["trained-1.pt"]["modelType"] == "detect"
    assert models["result"]["details"]["yoloe-11s-seg.pt"]["modelType"] == "yoloe"

    blocked = _call(server, out, METHOD_MODEL_REMOVE, {"name": "trained-1.pt"})
    assert "error" in blocked
    assert "先切换模型再删除" in blocked["error"]["message"]
    assert (models_dir / "trained-1.pt").is_file(), "当前模型拒绝删除"

    removed = _call(server, out, METHOD_MODEL_REMOVE, {"name": "custom.pt"})
    assert "error" not in removed, removed
    assert removed["result"]["removed"] is True
    assert "custom.pt" not in removed["result"]["models"]
    assert not (models_dir / "custom.pt").exists()

    status = _call(server, out, METHOD_YOLO_STATUS, {})
    assert "error" not in status, status
    assert status["result"]["runtime"]["modelType"] == "detect"
    assert status["result"]["runtime"]["model"] == "trained-1.pt"
