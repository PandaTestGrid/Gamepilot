"""模型登记表单元测试：`core/yolo_models.py` 的读写、迁移与检查写回。"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from gamepilot.core.yolo import yolo_models


def _raw(directory: Path, name: str) -> dict:
    return json.loads((directory / f"{Path(name).stem}.json").read_text(encoding="utf-8"))


def test_write_meta_roundtrip_keeps_extra_fields(tmp_path: Path) -> None:
    meta = yolo_models.write_meta(
        tmp_path,
        "a.pt",
        model_type="fixed",
        classes=["x"],
        source="trained",
        extra={"metrics": {"mAP50": 0.5}, "base": "yolo11n.pt", "parentModel": "old.pt"},
    )
    assert meta["registered"] is True
    assert meta["modelType"] == "fixed"
    assert meta["classes"] == ["x"]
    assert meta["source"] == "trained"
    assert _raw(tmp_path, "a.pt")["schemaVersion"] == 2
    assert not (tmp_path / "a.json.tmp").exists(), "原子写入不留临时文件"

    # 检查结果写回：类型/类别以权重为准，训练附加字段保留
    updated = yolo_models.record_inspection(tmp_path, "a.pt", "fixed", ["x", "y"])
    assert updated["classes"] == ["x", "y"]
    assert updated["metrics"] == {"mAP50": 0.5}
    assert updated["base"] == "yolo11n.pt"
    assert updated["source"] == "trained"
    assert updated["inspectedAt"]


def test_prompt_model_has_no_classes(tmp_path: Path) -> None:
    meta = yolo_models.write_meta(tmp_path, "p.pt", model_type="prompt", classes=["ignored"])
    assert meta["classes"] == []
    assert _raw(tmp_path, "p.pt")["classes"] == []


def test_fixed_model_requires_classes(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="类别名"):
        yolo_models.write_meta(tmp_path, "f.pt", model_type="fixed", classes=[])
    with pytest.raises(ValueError, match="类别名"):
        yolo_models.record_inspection(tmp_path, "f.pt", "fixed", [])


def test_reject_unknown_model_type(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="不合法"):
        yolo_models.write_meta(tmp_path, "x.pt", model_type="yoloe")
    with pytest.raises(ValueError, match="不合法"):
        yolo_models.write_meta(tmp_path, "x.pt", model_type="detect")


def test_legacy_values_migrate_on_read(tmp_path: Path) -> None:
    (tmp_path / "old-yoloe.json").write_text(json.dumps({"modelType": "yoloe"}), encoding="utf-8")
    (tmp_path / "old-detect.json").write_text(
        json.dumps({"modelType": "detect", "classes": ["button"]}), encoding="utf-8"
    )
    assert yolo_models.read_meta(tmp_path, "old-yoloe.pt")["modelType"] == "prompt"
    assert yolo_models.read_meta(tmp_path, "old-detect.pt")["modelType"] == "fixed"
    assert yolo_models.model_type(tmp_path, "old-detect.pt") == "fixed"


def test_invalid_meta_is_unregistered(tmp_path: Path) -> None:
    (tmp_path / "bad.json").write_text(json.dumps({"modelType": "wat"}), encoding="utf-8")
    (tmp_path / "empty.json").write_text(json.dumps({"modelType": "fixed", "classes": []}), encoding="utf-8")
    assert yolo_models.read_meta(tmp_path, "bad.pt") is None
    assert yolo_models.read_meta(tmp_path, "empty.pt") is None
    assert yolo_models.model_type(tmp_path, "bad.pt") == ""


def test_record_inspection_overrides_stale_registration(tmp_path: Path) -> None:
    yolo_models.write_meta(tmp_path, "m.pt", model_type="prompt", source="imported")
    meta = yolo_models.record_inspection(tmp_path, "m.pt", "fixed", ["enemy"])
    assert meta["modelType"] == "fixed"
    assert meta["classes"] == ["enemy"]
    assert meta["source"] == "imported", "来源链保留"
