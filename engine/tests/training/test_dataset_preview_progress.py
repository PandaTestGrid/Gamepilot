"""`model.dataset.preview` 的真实进度：scan 文档计数 / hash 图片计数 / 失败不发 complete。

不做 timer 假推进：completed 只在真正读文档、真正读图并 hash 时 +1。
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.training import training_dataset
from gamepilot.protocol import METHOD_MODEL_DATASET_PREVIEW
from gamepilot.rpc.stdio import RpcServer

Progress = list[tuple[str, int | None, int | None]]


def png(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    image = np.full((16, 24, 3), 127, np.uint8)
    image[0, 0] = [len(str(path)) % 255, 1, 2]
    assert cv2.imwrite(str(path), image)


def annotations(workflow: Path, examples: list[dict[str, Any]]) -> None:
    workflow.mkdir(parents=True, exist_ok=True)
    payload = {"version": 1, "groups": {"目标": examples}}
    (workflow / "annotations.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def example(template: str, rect: list[float] | None = None) -> dict[str, Any]:
    return {"template": template, "rect": rect or [0.1, 0.1, 0.2, 0.2], "label": "目标"}


def collect(events: Progress) -> Any:
    def record(phase: str, completed: int | None, total: int | None) -> None:
        events.append((phase, completed, total))

    return record


def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "ws"
    first = root / "甲"
    png(first / "annotations" / "a.png")
    png(first / "annotations" / "b.png")
    annotations(
        first,
        [
            example("annotations/a.png"),
            example("annotations/a.png", [0.4, 0.4, 0.1, 0.1]),
            example("annotations/b.png"),
        ],
    )
    second = root / "乙"
    png(second / "annotations" / "c.png")
    annotations(second, [example("annotations/c.png")])
    broken = root / "坏"
    broken.mkdir(parents=True)
    (broken / "annotations.json").write_text("{not json", encoding="utf-8")
    return root


def phases(events: Progress) -> list[str]:
    return [item[0] for item in events]


def test_scan_and_hash_counts_are_real(tmp_path: Path) -> None:
    root = workspace(tmp_path)
    events: Progress = []
    result = training_dataset.preview(str(root), progress=collect(events))
    # 3 个 annotations.json 文档（含一个坏的）：scan 逐文档 0/3 → 3/3
    scan = [item for item in events if item[0] == "scan"]
    assert scan == [("scan", 0, 3), ("scan", 1, 3), ("scan", 2, 3), ("scan", 3, 3)]
    # 真实待读图片：a.png / b.png / c.png 三张（a 被两个框引用只读一次）
    hashes = [item for item in events if item[0] == "hash"]
    assert hashes == [("hash", 0, 3), ("hash", 1, 3), ("hash", 2, 3), ("hash", 3, 3)]
    assert events[-1] == ("complete", 3, 3)
    assert phases(events).index("hash") > max(index for index, item in enumerate(events) if item[0] == "scan")
    # 结果与不带进度完全一致（旧调用语义不变）
    assert result == training_dataset.preview(str(root))


def test_hash_total_matches_needed_images(tmp_path: Path) -> None:
    root = tmp_path / "ws"
    workflow = root / "甲"
    png(workflow / "annotations" / "only.png")
    annotations(workflow, [example("annotations/only.png"), example("annotations/only.png", [0, 0, 1, 1])])
    events: Progress = []
    training_dataset.preview(str(root), progress=collect(events))
    hashes = [item for item in events if item[0] == "hash"]
    assert hashes == [("hash", 0, 1), ("hash", 1, 1)]
    assert events[-1] == ("complete", 1, 1)


def test_missing_image_still_counts_as_a_read_attempt(tmp_path: Path) -> None:
    root = tmp_path / "ws"
    workflow = root / "甲"
    png(workflow / "annotations" / "ok.png")
    annotations(workflow, [example("annotations/ok.png"), example("annotations/missing.png")])
    events: Progress = []
    result = training_dataset.preview(str(root), progress=collect(events))
    hashes = [item for item in events if item[0] == "hash"]
    assert hashes == [("hash", 0, 2), ("hash", 1, 2), ("hash", 2, 2)]
    assert any("标注图片缺失" in warning for warning in result["warnings"])


def test_failure_before_return_emits_no_complete(tmp_path: Path) -> None:
    root = workspace(tmp_path)
    events: Progress = []
    with pytest.raises(ValueError, match="sampleLimit"):
        training_dataset.preview(str(root), sample_limit=0, progress=collect(events))
    assert "complete" not in phases(events)
    assert "scan" in phases(events)  # 失败发生在扫描/哈希之后：已经报过的真实进度保留


def test_empty_workspace_reports_scan_zero_and_no_hash(tmp_path: Path) -> None:
    root = tmp_path / "empty"
    root.mkdir()
    events: Progress = []
    training_dataset.preview(str(root), progress=collect(events))
    assert phases(events) == ["scan", "complete"]
    assert events == [("scan", 0, 0), ("complete", 0, 0)]


def test_no_progress_call_is_bit_identical(tmp_path: Path) -> None:
    root = workspace(tmp_path)
    assert training_dataset.preview(str(root)) == training_dataset.preview(str(root), progress=None)


# --------------------------------------------------------------------------- #
# RPC：requestId 通知契约
# --------------------------------------------------------------------------- #


def call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any]) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 7, "method": method, "params": params}))
    response = None
    notifications = []
    for line in out.getvalue().splitlines():
        message = json.loads(line)
        if message.get("method") == "model.dataset.preview.progress":
            notifications.append(message["params"])
        if message.get("id") == 7:
            response = message
    assert response is not None, out.getvalue()
    return {"response": response, "notifications": notifications}


@pytest.fixture()
def rpc(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[RpcServer, io.StringIO, Path]:
    root = workspace(tmp_path)
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(root))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    out = io.StringIO()
    return RpcServer(io.StringIO(), out), out, root


def test_rpc_preview_emits_progress_only_with_request_id(rpc: Any) -> None:
    server, out, _root = rpc
    silent = call(server, out, METHOD_MODEL_DATASET_PREVIEW, {})
    assert "error" not in silent["response"]
    assert silent["notifications"] == []

    with_id = call(server, out, METHOD_MODEL_DATASET_PREVIEW, {"requestId": "req-preview-1"})
    assert "error" not in with_id["response"]
    events = with_id["notifications"]
    assert events, "带 requestId 必须收到真实进度"
    assert all(item["requestId"] == "req-preview-1" for item in events)
    assert all(set(item) == {"requestId", "phase", "completed", "total"} for item in events)
    assert next(item["phase"] for item in events) == "scan"
    assert events[-1] == {"requestId": "req-preview-1", "phase": "complete", "completed": 3, "total": 3}


def test_rpc_preview_ignores_blank_request_id(rpc: Any) -> None:
    server, out, _root = rpc
    blank = call(server, out, METHOD_MODEL_DATASET_PREVIEW, {"requestId": "   "})
    assert "error" not in blank["response"]
    assert blank["notifications"] == []
    non_string = call(server, out, METHOD_MODEL_DATASET_PREVIEW, {"requestId": 42})
    assert non_string["notifications"] == []


def test_rpc_preview_failure_emits_no_complete(rpc: Any) -> None:
    server, out, _root = rpc
    failed = call(
        server,
        out,
        METHOD_MODEL_DATASET_PREVIEW,
        {"requestId": "req-fail", "sampleLimit": 0},
    )
    assert "error" in failed["response"]
    assert "complete" not in [item["phase"] for item in failed["notifications"]]
