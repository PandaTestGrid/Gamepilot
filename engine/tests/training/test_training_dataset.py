"""训练数据体检 / YOLO 数据集导出（`core/training_dataset.py` + `model.dataset.*` RPC）。"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import shutil
from collections import Counter
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from gamepilot.core.training import training_dataset
from gamepilot.protocol import METHOD_MODEL_DATASET_EXPORT, METHOD_MODEL_DATASET_PREVIEW
from gamepilot.rpc.stdio import RpcServer


def _png(path: Path, width: int = 32, height: int = 24) -> None:
    """按**路径**生成内容不同的 PNG（同路径=同一画面；内容 hash 由测试控制）。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    image = np.full((height, width, 3), 127, dtype=np.uint8)
    digest = hashlib.sha1(str(path).encode("utf-8")).digest()
    image[0, 0] = list(digest[:3])  # 让不同路径的图内容不同
    image[0, 1] = list(digest[3:6])
    assert cv2.imwrite(str(path), image)


def _copy_png(source: Path, target: Path) -> None:
    """复制成同一画面（不同文件名/不同工作流，内容完全相同）。"""
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def _graph(workflow: Path, recognizers: dict[str, Any]) -> None:
    workflow.mkdir(parents=True, exist_ok=True)
    groups = {key: [{**item, "label": item.get("label") or value.get("label") or key}
                    for item in value.get("examples", [])] for key, value in recognizers.items()}
    payload = {"version": 1, "groups": groups}
    (workflow / "annotations.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")


def test_shared_container_annotations_are_not_counted_twice(tmp_path: Path) -> None:
    flow = tmp_path / "flow"
    _png(flow / "annotations" / "source.png")
    item = {"template": "annotations/source.png", "rect": [0.1, 0.1, 0.2, 0.2], "label": "敌人"}
    _graph(flow, {"ai_1": {"type": "yolo", "examples": [item]}, "敌人": {"type": "yolo", "examples": [item]}})
    scan = training_dataset._scan(str(tmp_path))
    assert len(scan.examples) == 1
    assert scan.examples[0].label == "敌人"


def _build_workspace(tmp_path: Path) -> Path:
    """两个含 yolo 的工作流（跨工作流同名 label、脏 label、缺图、坏 rect、自动名、孤儿图）+ 一个坏 JSON。"""
    root = tmp_path / "workspace"

    first = root / "斗技"
    _png(first / "annotations" / "战斗_ai0.png")
    _png(first / "annotations" / "战斗_ai1.png")
    _png(first / "annotations" / "old_ai9.png")  # 没有任何示例引用 → 孤儿
    _graph(
        first,
        {
            "战斗": {
                "type": "yolo",
                "examples": [
                    {"template": "annotations/战斗_ai0.png", "rect": [0.1, 0.1, 0.2, 0.2], "label": "战斗"},
                    {"template": "annotations/战斗_ai1.png", "rect": [0.5, 0.5, 0.1, 0.1], "label": "战斗"},
                    {"template": "annotations/missing_ai2.png", "rect": [0.2, 0.2, 0.1, 0.1], "label": "战斗"},
                    {"template": "annotations/战斗_ai0.png", "rect": "bad", "label": "战斗"},
                ],
            }
        },
    )

    second = root / "小组" / "探索"
    _png(second / "annotations" / "ai_3_ai0.png")
    _png(second / "annotations" / "ai_3_ai1.png")
    _png(second / "annotations" / "战斗_ai0.png")
    _graph(
        second,
        {
            "ai_3": {
                "type": "yolo",
                "examples": [
                    {"template": "annotations/ai_3_ai0.png", "rect": [0.1, 0.1, 0.2, 0.2], "label": "ai_3"},
                    {"template": "annotations/ai_3_ai1.png", "rect": [0.3, 0.3, 0.2, 0.2], "label": "ai_3"},
                ],
            },
            "战斗": {
                "type": "yolo",
                "examples": [
                    {"template": "annotations/战斗_ai0.png", "rect": [0.4, 0.4, 0.2, 0.2], "label": "战斗"},
                ],
            },
        },
    )

    broken = root / "坏工作流"
    broken.mkdir(parents=True)
    (broken / "annotations.json").write_text("{not json", encoding="utf-8")
    return root


def test_preview_counts_and_normalizes(tmp_path: Path) -> None:
    result = training_dataset.preview(str(_build_workspace(tmp_path)))

    # 画面/框分开算：6 个示例框来自 5 张画面（1 个标注图片缺失）
    assert result["totalImages"] == 5
    assert result["totalBoxes"] == 6
    assert result["orphanImages"] == 1
    assert result["ready"] is False
    assert [item["label"] for item in result["classes"]] == ["ai_3", "战斗"]

    by_label = {item["label"]: item for item in result["classes"]}
    assert by_label["ai_3"]["images"] == 2
    assert by_label["ai_3"]["boxes"] == 2
    assert by_label["战斗"]["images"] == 3
    assert by_label["战斗"]["boxes"] == 4
    assert by_label["战斗"]["workflowCount"] == 2
    assert "自动名建议改成有意义的类别名" in by_label["ai_3"]["notes"]

    warnings = "\n".join(result["warnings"])
    assert "标注图片缺失" in warnings
    assert "标注框不合法" in warnings
    assert "跳过无法解析的" in warnings
    assert "没有被任何标注引用" in warnings

    workflow_names = [item["name"] for item in result["workflows"]]
    assert workflow_names == ["坏工作流", "小组/探索", "斗技"]
    assert {item["name"]: item["yoloRecognizers"] for item in result["workflows"]} == {
        "坏工作流": 0,
        "小组/探索": 0,
        "斗技": 0,
    }

    blockers = "\n".join(result["blockers"])
    assert "类别「ai_3」只有 2 张画面" in blockers
    assert "类别「战斗」只有 3 张画面" in blockers


def test_preview_ready_when_enough_samples(tmp_path: Path) -> None:
    workflow = tmp_path / "workspace" / "够数"
    examples: list[dict[str, Any]] = []
    for index in range(20):
        name = f"target_ai{index}.png"
        _png(workflow / "annotations" / name)
        examples.append({"template": f"annotations/{name}", "rect": [0.1, 0.1, 0.2, 0.2], "label": "target"})
    _graph(workflow, {"target": {"type": "yolo", "examples": examples}})

    result = training_dataset.preview(str(tmp_path / "workspace"))
    assert result["ready"] is True
    assert result["blockers"] == []
    assert result["totalImages"] == 20
    assert result["classes"][0]["workflowCount"] == 1


def test_preview_samples_are_jpeg_thumbnails_per_class_first(tmp_path: Path) -> None:
    result = training_dataset.preview(str(_build_workspace(tmp_path)))
    samples = result["samples"]
    assert len(samples) == 5, "2 类共 5 张画面（缺图跳过，最多 12）"
    assert [item["label"] for item in samples[:2]] == ["ai_3", "战斗"], "先每类取 1 张"
    assert Counter(item["label"] for item in samples) == {"ai_3": 2, "战斗": 3}
    for item in samples:
        assert set(item) == {"label", "image", "width", "height", "rect", "source", "boxes", "boxList"}
        assert item["boxes"] == 1, "这批示例每张画面 1 个框"
        assert item["boxList"] == [
            {"label": item["label"], "rect": item["rect"]},
        ], "单框画面的 boxList"
        assert str(item["image"]).startswith("data:image/jpeg;base64,")
        assert len(item["rect"]) == 4 and all(isinstance(value, float) for value in item["rect"])
        assert str(item["source"]).endswith(".png") and "/annotations/" in str(item["source"])
        assert (item["width"], item["height"]) == (32, 24), "宽高是原图尺寸（rect 用它换算）"
        raw = base64.b64decode(str(item["image"]).split(",", 1)[1])
        assert raw.startswith(b"\xff\xd8"), "必须是 JPEG"
        decoded = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        assert decoded is not None and max(decoded.shape[:2]) <= 480
    assert all("missing" not in str(item["source"]) for item in samples), "缺图必须跳过"


def test_preview_samples_capped_at_twelve_with_class_rotation(tmp_path: Path) -> None:
    workflow = tmp_path / "workspace" / "很多"
    alpha: list[dict[str, Any]] = []
    beta: list[dict[str, Any]] = []
    for bucket, label in ((alpha, "alpha"), (beta, "beta")):
        for index in range(10):
            name = f"{label}_ai{index}.png"
            _png(workflow / "annotations" / name)
            bucket.append({"template": f"annotations/{name}", "rect": [0.1, 0.1, 0.2, 0.2], "label": label})
    _graph(workflow, {"alpha": {"type": "yolo", "examples": alpha}, "beta": {"type": "yolo", "examples": beta}})

    samples = training_dataset.preview(str(tmp_path / "workspace"))["samples"]
    assert len(samples) == 12
    assert [item["label"] for item in samples[:2]] == ["alpha", "beta"], "每类先 1 张"
    assert Counter(item["label"] for item in samples) == {"alpha": 6, "beta": 6}, "随后按类轮转"


def test_preview_sources_aggregate_by_workflow(tmp_path: Path) -> None:
    sources = training_dataset.preview(str(_build_workspace(tmp_path)))["sources"]
    assert [item["workflow"] for item in sources] == ["小组/探索", "斗技"]
    by_name = {item["workflow"]: item for item in sources}
    assert by_name["斗技"]["examples"] == 3
    assert by_name["斗技"]["classes"] == ["战斗"]
    assert by_name["小组/探索"]["examples"] == 3
    assert by_name["小组/探索"]["classes"] == ["ai_3", "战斗"]
    assert all(Path(str(item["path"])).is_dir() for item in sources)


def test_export_dataset_structure_and_split(tmp_path: Path) -> None:
    root = _build_workspace(tmp_path)
    target = tmp_path / "dataset"
    # Two validation images are necessary to cover these disjoint classes.
    result = training_dataset.export(str(root), str(target), val_ratio=0.4)

    # 6 个示例框里 1 个图片缺失 → 导出 5 张画面 / 5 个框（每张 1 框）
    assert result["images"] == 5
    assert result["boxes"] == 5
    assert result["train"] == 3
    assert result["val"] == 2
    assert result["classes"] == [
        {"label": "ai_3", "images": 2, "train": 1, "val": 1},
        {"label": "战斗", "images": 3, "train": 2, "val": 1},
    ]

    for split in ("train", "val"):
        assert (target / "images" / split).is_dir()
        assert (target / "labels" / split).is_dir()
    assert len(list((target / "images" / "train").glob("*.jpg"))) == 3
    assert len(list((target / "images" / "val").glob("*.jpg"))) == 2
    assert len(list((target / "labels" / "train").glob("*.txt"))) == 3
    assert len(list((target / "labels" / "val").glob("*.txt"))) == 2

    # PNG → JPEG 真的能读回来
    image = cv2.imread(str(next((target / "images" / "train").glob("*.jpg"))), cv2.IMREAD_COLOR)
    assert image is not None and image.shape[:2] == (24, 32)

    # 类别 id 按 label 排序：ai_3=0、战斗=1；坐标 6 位小数
    label_lines = [path.read_text(encoding="utf-8").strip() for path in (target / "labels").rglob("*.txt")]
    assert "1 0.500000 0.500000 0.200000 0.200000" in label_lines
    assert any(line.startswith("0 ") for line in label_lines)

    yaml_text = (target / "data.yaml").read_text(encoding="utf-8")
    assert "train: images/train" in yaml_text
    assert "val: images/val" in yaml_text
    assert '0: "ai_3"' in yaml_text
    assert '1: "战斗"' in yaml_text

    meta = json.loads((target / "meta.json").read_text(encoding="utf-8"))
    assert meta["images"] == 5
    assert meta["frames"] == 5
    assert meta["boxes"] == 5
    assert meta["multiBoxFrames"] == 0
    assert [item["label"] for item in meta["classes"]] == ["ai_3", "战斗"]
    assert isinstance(meta["generatedAt"], str) and meta["generatedAt"]
    # 缺图必须在 warnings 里留痕（无内容 hash，不进入画面集合）
    assert any("标注图片缺失" in message for message in meta["warnings"])


def test_export_same_frame_multiple_boxes_one_image(tmp_path: Path) -> None:
    workflow = tmp_path / "workspace" / "多框"
    _png(workflow / "annotations" / "frame.png")
    _copy_png(workflow / "annotations" / "frame.png", workflow / "annotations" / "frame_copy.png")
    examples = [
        {"template": "annotations/frame.png", "rect": [0.1, 0.1, 0.2, 0.2], "label": "enemy"},
        {"template": "annotations/frame.png", "rect": [0.5, 0.1, 0.2, 0.2], "label": "enemy"},
        # 同一画面的不同文件名（内容 hash 相同）也必须合并
        {"template": "annotations/frame_copy.png", "rect": [0.1, 0.5, 0.2, 0.2], "label": "enemy"},
    ]
    _graph(workflow, {"enemy": {"type": "yolo", "examples": examples}})

    preview = training_dataset.preview(str(tmp_path / "workspace"))
    assert preview["totalImages"] == 1, "3 个框都在同一画面"
    assert preview["totalBoxes"] == 3
    assert preview["classes"][0]["images"] == 1
    assert preview["classes"][0]["boxes"] == 3
    assert any("同一画面有多个框：共 1 张图 / 3 个框（按一张图多框处理）" in item for item in preview["warnings"])
    assert preview["samples"][0]["boxes"] == 3
    sample = preview["samples"][0]
    assert sample["boxList"] == [
        {"label": "enemy", "rect": [0.1, 0.1, 0.2, 0.2]},
        {"label": "enemy", "rect": [0.1, 0.5, 0.2, 0.2]},
        {"label": "enemy", "rect": [0.5, 0.1, 0.2, 0.2]},
    ], "同图多框：boxList 带全部框且按 (label, rect) 稳定排序"

    target = tmp_path / "dataset"
    result = training_dataset.export(str(tmp_path / "workspace"), str(target))
    assert result["images"] == 1 and result["boxes"] == 3
    # A single unique image cannot provide independent validation; never leak it.
    assert result["train"] == 1 and result["val"] == 0
    assert any("验证集为空" in item for item in result["warnings"])
    assert len(list((target / "images" / "train").glob("*.jpg"))) == 1
    assert len(list((target / "images" / "val").glob("*.jpg"))) == 0
    lines = (target / "labels" / "train" / "img_0001.txt").read_text(encoding="utf-8").strip().splitlines()
    assert len(lines) == 3, "一张图多框：label 写多行"
    assert all(line.startswith("0 ") for line in lines)
    assert len(set(lines)) == 3, "三个不同位置的框"
    meta = json.loads((target / "meta.json").read_text(encoding="utf-8"))
    assert meta["multiBoxFrames"] == 1 and meta["multiBoxes"] == 3


def test_export_cross_recognizer_multi_class_same_frame(tmp_path: Path) -> None:
    workflow = tmp_path / "workspace" / "多类"
    _png(workflow / "annotations" / "frame.png")
    _graph(
        workflow,
        {
            "hero": {
                "type": "yolo",
                "examples": [{"template": "annotations/frame.png", "rect": [0.1, 0.1, 0.2, 0.2]}],
            },
            "enemy": {
                "type": "yolo",
                "examples": [{"template": "annotations/frame.png", "rect": [0.5, 0.5, 0.2, 0.2]}],
            },
        },
    )

    preview = training_dataset.preview(str(tmp_path / "workspace"))
    assert preview["totalImages"] == 1
    assert preview["totalBoxes"] == 2
    assert [item["label"] for item in preview["classes"]] == ["enemy", "hero"]
    assert all(item["images"] == 1 and item["boxes"] == 1 for item in preview["classes"])
    sample = preview["samples"][0]
    assert sample["boxes"] == 2
    assert [box["label"] for box in sample["boxList"]] == ["enemy", "hero"], "多类同图：boxList 每框带 label"
    assert [box["rect"] for box in sample["boxList"]] == [[0.5, 0.5, 0.2, 0.2], [0.1, 0.1, 0.2, 0.2]]

    target = tmp_path / "dataset"
    result = training_dataset.export(str(tmp_path / "workspace"), str(target))
    assert result["images"] == 1 and result["boxes"] == 2
    lines = (target / "labels" / "train" / "img_0001.txt").read_text(encoding="utf-8").strip().splitlines()
    assert len(lines) == 2 and {line.split()[0] for line in lines} == {"0", "1"}, "跨识别器同图合并、多类多行"
    yaml_text = (target / "data.yaml").read_text(encoding="utf-8")
    assert '0: "enemy"' in yaml_text and '1: "hero"' in yaml_text


def test_multi_class_labels_on_same_frame(tmp_path: Path) -> None:
    """同一识别器/同一画面的多个示例框可以标不同类别（按框 label 归类，不归一）。"""
    workflow = tmp_path / "workspace" / "多类标注"
    _png(workflow / "annotations" / "frame.png")
    _graph(
        workflow,
        {
            "battle": {
                "type": "yolo",
                "examples": [
                    {"template": "annotations/frame.png", "rect": [0.1, 0.1, 0.2, 0.2], "label": "enemy"},
                    {"template": "annotations/frame.png", "rect": [0.5, 0.5, 0.2, 0.2], "label": "hero"},
                ],
            }
        },
    )

    preview = training_dataset.preview(str(tmp_path / "workspace"))
    assert preview["totalImages"] == 1
    assert preview["totalBoxes"] == 2
    assert [item["label"] for item in preview["classes"]] == ["enemy", "hero"], "多类标注按框 label 分类"
    assert all(item["images"] == 1 and item["boxes"] == 1 for item in preview["classes"])
    assert not any("归一" in item for item in preview["warnings"]), "多类标注不能报归一 warning"
    notes = {item["label"]: item["notes"] for item in preview["classes"]}
    assert notes == {"enemy": [], "hero": []}
    sample = preview["samples"][0]
    assert sample["boxes"] == 2
    assert [box["label"] for box in sample["boxList"]] == ["enemy", "hero"]

    target = tmp_path / "dataset"
    result = training_dataset.export(str(tmp_path / "workspace"), str(target))
    assert result["images"] == 1 and result["boxes"] == 2
    lines = (target / "labels" / "train" / "img_0001.txt").read_text(encoding="utf-8").strip().splitlines()
    assert len(lines) == 2 and {line.split()[0] for line in lines} == {"0", "1"}, "同图两类：两行不同 class id"
    yaml_text = (target / "data.yaml").read_text(encoding="utf-8")
    assert '0: "enemy"' in yaml_text and '1: "hero"' in yaml_text


def test_export_splits_by_frame_not_box(tmp_path: Path) -> None:
    workflow = tmp_path / "workspace" / "切分按画面"
    examples: list[dict[str, Any]] = []
    for index in range(5):
        name = f"frame{index}.png"
        _png(workflow / "annotations" / name)
        examples.append({"template": f"annotations/{name}", "rect": [0.1, 0.1, 0.2, 0.2], "label": "target"})
        examples.append({"template": f"annotations/{name}", "rect": [0.5, 0.5, 0.2, 0.2], "label": "target"})
    _graph(workflow, {"target": {"type": "yolo", "examples": examples}})

    preview = training_dataset.preview(str(tmp_path / "workspace"))
    assert preview["totalImages"] == 5
    assert preview["totalBoxes"] == 10

    target = tmp_path / "dataset"
    result = training_dataset.export(str(tmp_path / "workspace"), str(target))
    assert result["images"] == 5 and result["boxes"] == 10
    assert result["train"] + result["val"] == 5, "按画面切分：5 张画面分到 train/val"
    assert result["val"] >= 1
    for split in ("train", "val"):
        image_count = len(list((target / "images" / split).glob("*.jpg")))
        label_files = list((target / "labels" / split).glob("*.txt"))
        assert image_count == len(label_files)
        for label_file in label_files:
            assert len(label_file.read_text(encoding="utf-8").strip().splitlines()) == 2, "每张画面 2 行 label"
    assert result["train"] == 4 and result["val"] == 1


def test_export_accepts_existing_empty_dir(tmp_path: Path) -> None:
    root = _build_workspace(tmp_path)
    target = tmp_path / "empty-target"
    target.mkdir()
    result = training_dataset.export(str(root), str(target))
    assert result["images"] == 5
    assert (target / "meta.json").is_file()


def test_export_rejects_unsuitable_targets(tmp_path: Path) -> None:
    root = _build_workspace(tmp_path)

    busy = tmp_path / "busy"
    busy.mkdir()
    (busy / "keep.txt").write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="必须不存在或为空目录"):
        training_dataset.export(str(root), str(busy))

    file_target = tmp_path / "not-a-dir"
    file_target.write_text("x", encoding="utf-8")
    with pytest.raises(ValueError, match="不是文件夹"):
        training_dataset.export(str(root), str(file_target))

    with pytest.raises(ValueError, match="val_ratio"):
        training_dataset.export(str(root), str(tmp_path / "d1"), val_ratio=1.5)
    with pytest.raises(ValueError, match="jpeg_quality"):
        training_dataset.export(str(root), str(tmp_path / "d2"), jpeg_quality=0)

    empty_root = tmp_path / "empty"
    empty_root.mkdir()
    with pytest.raises(ValueError, match="没有可导出的 YOLO 训练数据"):
        training_dataset.export(str(empty_root), str(tmp_path / "d3"))


def test_export_filters_classes_and_sources(tmp_path: Path) -> None:
    root = _build_workspace(tmp_path)

    # 只训 战斗：3 张画面 / 3 个框（缺图不计），data.yaml 只有战斗
    class_target = tmp_path / "d-classes"
    by_class = training_dataset.export(str(root), str(class_target), classes=["战斗"])
    assert by_class["images"] == 3 and by_class["boxes"] == 3
    assert [item["label"] for item in by_class["classes"]] == ["战斗"]
    assert by_class["classes"][0] == {"label": "战斗", "images": 3, "train": 2, "val": 1}
    yaml_text = (class_target / "data.yaml").read_text(encoding="utf-8")
    assert '0: "战斗"' in yaml_text and "ai_3" not in yaml_text
    for label_file in (class_target / "labels").rglob("*.txt"):
        assert all(line.startswith("0 ") for line in label_file.read_text(encoding="utf-8").strip().splitlines())

    # 只用 斗技 来源：2 张画面 / 2 个框
    source_target = tmp_path / "d-sources"
    by_source = training_dataset.export(str(root), str(source_target), sources=["斗技"])
    assert by_source["images"] == 2 and by_source["boxes"] == 2
    assert by_source["classes"][0]["label"] == "战斗"

    # 类别 + 来源组合
    combo_target = tmp_path / "d-combo"
    combo = training_dataset.export(str(root), str(combo_target), classes=["ai_3"], sources=["小组/探索"])
    assert combo["images"] == 2 and combo["boxes"] == 2
    assert [item["label"] for item in combo["classes"]] == ["ai_3"]

    # 未知名忽略并 warning（不是硬错误）
    mixed_target = tmp_path / "d-mixed"
    mixed = training_dataset.export(
        str(root),
        str(mixed_target),
        classes=["战斗", "不存在"],
        sources=["斗技", "不存在工作流"],
    )
    assert mixed["images"] == 2 and mixed["boxes"] == 2
    assert any("类别「不存在」不在当前数据里，已忽略" in item for item in mixed["warnings"])
    assert any("数据来源「不存在工作流」不存在，已忽略" in item for item in mixed["warnings"])

    with pytest.raises(ValueError, match="筛选后没有可导出"):
        training_dataset.export(str(root), str(tmp_path / "d-none"), classes=["zzz"])


def test_options_lists_classes_and_sources(tmp_path: Path) -> None:
    options = training_dataset.options(str(_build_workspace(tmp_path)))
    assert options["classes"] == ["ai_3", "战斗"]
    assert [item["workflow"] for item in options["sources"]] == ["小组/探索", "斗技"]


def _call(server: RpcServer, out: io.StringIO, method: str, params: dict[str, Any]) -> dict[str, Any]:
    out.seek(0)
    out.truncate(0)
    server.handle_line(json.dumps({"jsonrpc": "2.0", "id": 9, "method": method, "params": params}))
    for line in out.getvalue().splitlines():
        message: dict[str, Any] = json.loads(line)
        if message.get("id") == 9:
            return message
    raise AssertionError(f"没有收到 {method} 的响应: {out.getvalue()!r}")


def test_rpc_preview_and_export(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = _build_workspace(tmp_path)
    monkeypatch.setenv("GAMEPILOT_WORKSPACE_DIR", str(root))
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config"))
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)

    preview = _call(server, out, METHOD_MODEL_DATASET_PREVIEW, {})
    assert "error" not in preview, preview
    assert preview["result"]["totalImages"] == 5
    assert preview["result"]["totalBoxes"] == 6
    assert preview["result"]["orphanImages"] == 1

    target = tmp_path / "dataset-rpc"
    exported = _call(server, out, METHOD_MODEL_DATASET_EXPORT, {"dir": str(target)})
    assert "error" not in exported, exported
    assert exported["result"]["images"] == 5
    assert (target / "data.yaml").is_file()

    missing = _call(server, out, METHOD_MODEL_DATASET_EXPORT, {})
    assert "error" in missing
    assert "dir" in missing["error"]["message"]


def test_rpc_preview_falls_back_to_project_parent(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = _build_workspace(tmp_path)
    monkeypatch.setenv("GAMEPILOT_CONFIG_DIR", str(tmp_path / "config-fallback"))
    monkeypatch.delenv("GAMEPILOT_WORKSPACE_DIR", raising=False)
    out = io.StringIO()
    server = RpcServer(io.StringIO(), out)
    server.sessions.use_project(str(root / "斗技"))

    preview = _call(server, out, METHOD_MODEL_DATASET_PREVIEW, {})
    assert "error" not in preview, preview
    assert Path(preview["result"]["root"]).resolve() == root.resolve()


def test_export_sparse_classes_never_duplicate_training_images(tmp_path: Path) -> None:
    """Singleton labels cannot cover both splits; exact disjoint image counts win."""
    root = tmp_path / "ws"
    workflow = root / "wf"
    annotations = workflow / "annotations"
    annotations.mkdir(parents=True)
    examples = []
    for index, (label, color) in enumerate((("目标A", 60), ("目标B", 120))):
        image = np.zeros((40, 40, 3), dtype=np.uint8)
        image[:, :] = color
        filename = f"{label}_ai{index}.png"
        assert cv2.imwrite(str(annotations / filename), image)
        examples.append({"template": f"annotations/{filename}", "rect": [0.1, 0.1, 0.5, 0.5], "label": label})
    graph = {
        "recognizers": {
            "rec_a": {"type": "yolo", "label": "目标A", "examples": [examples[0]]},
            "rec_b": {"type": "yolo", "label": "目标B", "examples": [examples[1]]},
        }
    }
    _graph(workflow, graph["recognizers"])

    target = tmp_path / "dataset"
    result = training_dataset.export(str(root), str(target))
    assert result["images"] == 2
    assert result["train"] == 1
    assert result["val"] == 1
    val_images = list((target / "images" / "val").glob("*.jpg"))
    assert len(val_images) == 1
    train_names = {path.name for path in (target / "images" / "train").glob("*.jpg")}
    assert train_names.isdisjoint(path.name for path in val_images)
    assert any("未同时覆盖" in item for item in result["warnings"])
    meta = json.loads((target / "meta.json").read_text(encoding="utf-8"))
    assert meta["valFallback"] is False
