"""模型登记：`<name>.json` 是模型类型的唯一事实来源。

覆盖：
- 没有登记 → `registered=False`，不按文件名/空值猜类型；
- 旧值 yoloe/detect 读取时迁移为 prompt/fixed；
- `yolo.status` 的 modelType/modelRegistered；
- `yolo.model.set` 对未登记模型先检查登记，失败不切换；
- `yolo.model.add` 检查失败撤销导入；
- `model.remove` 的行为不变。
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest

from gamepilot.core.yolo import yolo, yolo_component, yolo_models
from gamepilot.core.yolo.yolo import YOLO_MANAGER
from gamepilot.protocol import (
    METHOD_MODEL_REMOVE,
    METHOD_YOLO_ADD_MODEL,
    METHOD_YOLO_INSPECT_MODEL,
    METHOD_YOLO_MODELS,
    METHOD_YOLO_SET_MODEL,
    METHOD_YOLO_STATUS,
)
from gamepilot.rpc import inference as inference_rpc
from gamepilot.rpc.stdio import RpcServer


def _write_pt(directory: Path, name: str, *, size: int = 2 * 1024 * 1024) -> Path:
    path = directory / name
    path.write_bytes(b"0" * size)  # 2MB：sizeMb 可断言
    return path


def _write_meta(directory: Path, name: str, meta: dict[str, Any]) -> None:
    (directory / f"{Path(name).stem}.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")


@pytest.fixture()
def models_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    directory = tmp_path / "models"
    directory.mkdir()
    # 开发态模型目录：没有组件时用 GAMEPILOT_YOLO_MODEL_DIR
    monkeypatch.setattr(yolo_component, "worker_exe", lambda: None)
    monkeypatch.setattr(yolo_component, "status", lambda: {})
    monkeypatch.setenv("GAMEPILOT_YOLO_MODEL_DIR", str(directory))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(tmp_path / "workspace"))

    _write_pt(directory, "trained-1.pt")
    _write_meta(
        directory,
        "trained-1.pt",
        {
            "schemaVersion": 2,
            "modelType": "fixed",
            "classes": ["enemy", "boss"],
            "metrics": {"mAP50": 0.62, "loss": 1.2},
            "base": "yolo11n.pt",
            "createdAt": "2026-10-27T12:00:00",
            "source": "trained",
            "parentModel": "model-20261027-1100.pt",
        },
    )
    # 旧登记值：迁移读成 prompt/fixed（不再写回旧值）
    _write_pt(directory, "legacy-detect.pt")
    _write_meta(directory, "legacy-detect.pt", {"modelType": "detect", "classes": ["按钮"]})
    _write_pt(directory, "legacy-yoloe.pt")
    _write_meta(directory, "legacy-yoloe.pt", {"modelType": "yoloe"})
    _write_pt(directory, "custom.pt")  # 无登记
    return directory


def test_model_details_use_registration_only(models_dir: Path) -> None:
    details = yolo_component.model_details()
    assert set(details) == {"custom.pt", "legacy-detect.pt", "legacy-yoloe.pt", "trained-1.pt"}

    trained = details["trained-1.pt"]
    assert trained["registered"] is True
    assert trained["modelType"] == "fixed"
    assert trained["classes"] == ["enemy", "boss"]
    assert trained["metrics"] == {"mAP50": 0.62, "loss": 1.2}
    assert trained["base"] == "yolo11n.pt"
    assert trained["createdAt"] == "2026-10-27T12:00:00"
    assert trained["source"] == "trained"
    assert trained["parent"] == "model-20261027-1100.pt", "增量训练来源链"
    assert trained["sizeMb"] == 2.0

    # 旧值单向迁移
    assert details["legacy-detect.pt"]["modelType"] == "fixed"
    assert details["legacy-detect.pt"]["classes"] == ["按钮"]
    assert details["legacy-yoloe.pt"]["modelType"] == "prompt"
    assert details["legacy-yoloe.pt"]["classes"] == [], "提示模型的类别由识别器决定，登记里恒为空"

    # 未登记：显式状态，不编造类型/类别
    assert details["custom.pt"] == {"name": "custom.pt", "registered": False, "sizeMb": 2.0}


def test_remove_model_deletes_weights_and_metadata(models_dir: Path) -> None:
    remaining = yolo_component.remove_model("trained-1.pt")
    assert "trained-1.pt" not in remaining
    assert not (models_dir / "trained-1.pt").exists()
    assert not (models_dir / "trained-1.json").exists()

    with pytest.raises(RuntimeError, match="模型不存在"):
        yolo_component.remove_model("trained-1.pt")
    with pytest.raises(ValueError, match="不合法"):
        yolo_component.remove_model("..\\evil.pt")


def test_invalid_registration_is_unregistered(models_dir: Path) -> None:
    _write_pt(models_dir, "bad.pt")
    _write_meta(models_dir, "bad.pt", {"modelType": "unknown"})
    _write_pt(models_dir, "no-classes.pt")
    _write_meta(models_dir, "no-classes.pt", {"modelType": "fixed", "classes": []})
    _write_pt(models_dir, "broken.pt")
    (models_dir / "broken.json").write_text("{not json", encoding="utf-8")

    details = yolo_component.model_details()
    for name in ("bad.pt", "no-classes.pt", "broken.pt"):
        assert details[name]["registered"] is False, name
        assert "modelType" not in details[name], name


def test_status_reports_registration(models_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")
    status = YOLO_MANAGER.status()
    assert status["modelType"] == "fixed"
    assert status["modelRegistered"] is True

    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "custom.pt")
    status = YOLO_MANAGER.status()
    assert status["modelType"] == "", "未登记不能兜底成任何类型"
    assert status["modelRegistered"] is False


def test_set_model_inspects_unregistered_model(models_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")
    saved: list[str] = []
    monkeypatch.setattr(yolo_component, "save_selected_model", lambda name: saved.append(name))
    stop = Mock()
    monkeypatch.setattr(YOLO_MANAGER, "_stop_worker", stop)

    def fake_inspect(name: str) -> dict[str, Any]:
        assert name == "custom.pt"
        return yolo_models.write_meta(
            models_dir, name, model_type="fixed", classes=["骑马"], source="imported", inspected=True
        )

    monkeypatch.setattr(yolo, "inspect_model", fake_inspect)
    result = YOLO_MANAGER.set_model("custom.pt")
    assert result["modelType"] == "fixed"
    assert result["details"]["custom.pt"]["registered"] is True
    assert saved == ["custom.pt"]
    stop.assert_called_once()


def test_set_model_inspection_failure_keeps_current_selection(
    models_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")
    saved: list[str] = []
    monkeypatch.setattr(yolo_component, "save_selected_model", lambda name: saved.append(name))

    def refuse(name: str) -> dict[str, Any]:
        raise RuntimeError(f"模型无法加载：{name}")

    monkeypatch.setattr(yolo, "inspect_model", refuse)
    with pytest.raises(RuntimeError, match="模型无法加载"):
        YOLO_MANAGER.set_model("custom.pt")
    assert saved == []
    assert YOLO_MANAGER._model_selected == "trained-1.pt"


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
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")

    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)

    models = _call(server, out, METHOD_YOLO_MODELS, {})
    assert "error" not in models, models
    assert models["result"]["model"] == "trained-1.pt"
    assert models["result"]["details"]["trained-1.pt"]["modelType"] == "fixed"
    assert models["result"]["details"]["custom.pt"]["registered"] is False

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
    assert status["result"]["runtime"]["modelType"] == "fixed"
    assert status["result"]["runtime"]["modelRegistered"] is True
    assert status["result"]["runtime"]["model"] == "trained-1.pt"


def test_rpc_add_model_registers_inspected_model(
    models_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "picked.pt"
    source.write_bytes(b"weights")

    def fake_inspect(name: str) -> dict[str, Any]:
        return yolo_models.write_meta(
            models_dir, name, model_type="prompt", source="imported", inspected=True
        )

    monkeypatch.setattr(inference_rpc, "inspect_model", fake_inspect)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    reply = _call(server, out, METHOD_YOLO_ADD_MODEL, {"path": str(source)})
    assert "error" not in reply, reply
    assert reply["result"]["added"] == ["picked.pt"]
    assert (models_dir / "picked.pt").is_file()
    details = yolo_component.model_details()
    assert details["picked.pt"]["registered"] is True
    assert details["picked.pt"]["modelType"] == "prompt"
    assert source.is_file(), "源文件不属于撤销范围"


def test_rpc_add_model_rolls_back_when_inspection_fails(
    models_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "broken.pt"
    source.write_bytes(b"weights")

    def refuse(name: str) -> dict[str, Any]:
        raise RuntimeError(f"权重加载失败：{name}")

    monkeypatch.setattr(inference_rpc, "inspect_model", refuse)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    reply = _call(server, out, METHOD_YOLO_ADD_MODEL, {"path": str(source)})
    assert "error" in reply
    assert "已撤销导入" in reply["error"]["message"]
    assert not (models_dir / "broken.pt").exists(), "检查失败不能留下未登记模型"
    assert not (models_dir / "broken.json").exists()
    assert "broken.pt" not in yolo_component.list_models()


def test_rpc_set_model_requires_registration(models_dir: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")
    monkeypatch.setattr(yolo_component, "save_selected_model", Mock())
    monkeypatch.setattr(YOLO_MANAGER, "_stop_worker", Mock())

    def fake_inspect(name: str) -> dict[str, Any]:
        return yolo_models.write_meta(
            models_dir, name, model_type="fixed", classes=["按钮"], source="imported", inspected=True
        )

    monkeypatch.setattr(yolo, "inspect_model", fake_inspect)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    reply = _call(server, out, METHOD_YOLO_SET_MODEL, {"model": "custom.pt"})
    assert "error" not in reply, reply
    assert reply["result"]["modelType"] == "fixed"
    assert reply["result"]["modelRegistered"] is True
    assert reply["result"]["details"]["custom.pt"]["modelType"] == "fixed"


def test_rpc_inspect_model_registers_without_switching(
    models_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(YOLO_MANAGER, "_model_selected", "trained-1.pt")
    save = Mock()
    monkeypatch.setattr(yolo_component, "save_selected_model", save)

    def fake_inspect(name: str) -> dict[str, Any]:
        return yolo_models.write_meta(
            models_dir, name, model_type="prompt", source="imported", inspected=True
        )

    monkeypatch.setattr(inference_rpc, "inspect_model", fake_inspect)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    reply = _call(server, out, METHOD_YOLO_INSPECT_MODEL, {"model": "custom.pt"})
    assert "error" not in reply, reply
    assert reply["result"]["model"] == "custom.pt"
    assert reply["result"]["modelType"] == "prompt"
    assert reply["result"]["details"]["custom.pt"]["registered"] is True
    # 只登记，不切换当前模型
    save.assert_not_called()
    assert YOLO_MANAGER._model_selected == "trained-1.pt"
