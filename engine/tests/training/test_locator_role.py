"""定位器登记字段 `role`：写入、透传到 model_details、worker 上报后重写登记时不丢（契约 C5）。"""

from __future__ import annotations

import json
from pathlib import Path

from gamepilot.core.yolo import yolo_models


def _write(directory: Path, name: str = "loc.pt", **extra: object) -> dict:
    (directory / name).write_bytes(b"w")
    return yolo_models.write_meta(
        directory, name, model_type="fixed", classes=["目标"], source="trained", extra={"epochs": 3, **extra}
    )


def test_role_is_written_read_and_listed(tmp_path: Path) -> None:
    meta = _write(tmp_path, role="locator")
    assert meta["role"] == "locator" and meta["classes"] == ["目标"]
    assert json.loads((tmp_path / "loc.json").read_text(encoding="utf-8"))["role"] == "locator"
    assert yolo_models.model_details(tmp_path)["loc.pt"]["role"] == "locator"


def test_role_survives_worker_inspection_rewrite(tmp_path: Path) -> None:
    _write(tmp_path, role="locator")
    # worker 加载权重后上报能力 → record_inspection → write_meta 重写登记
    rewritten = yolo_models.record_inspection(tmp_path, "loc.pt", "fixed", ["目标"])
    assert rewritten["role"] == "locator" and "inspectedAt" in rewritten
    assert yolo_models.model_details(tmp_path)["loc.pt"]["role"] == "locator"
    # 类别变化（权重优先）时 role 仍然保留
    changed = yolo_models.record_inspection(tmp_path, "loc.pt", "fixed", ["目标", "x"])
    assert changed["role"] == "locator"


def test_unknown_or_missing_role_is_dropped(tmp_path: Path) -> None:
    meta = _write(tmp_path, "weird.pt", role="boss")
    assert "role" not in meta
    plain = _write(tmp_path, "plain.pt")
    assert "role" not in plain
    details = yolo_models.model_details(tmp_path)
    assert "role" not in details["weird.pt"] and "role" not in details["plain.pt"]


def test_role_can_be_read_from_older_registration_without_role(tmp_path: Path) -> None:
    (tmp_path / "old.pt").write_bytes(b"w")
    (tmp_path / "old.json").write_text(
        json.dumps({"schemaVersion": 2, "modelType": "fixed", "classes": ["a"], "source": "trained"}),
        encoding="utf-8",
    )
    assert "role" not in yolo_models.read_meta(tmp_path, "old.pt")
