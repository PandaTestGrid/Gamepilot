"""分类器登记表（契约 C2）：路径、元数据校验、原子写入、列表、删除、fixture。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from gamepilot.config import config_dir
from gamepilot.core.classifier import classifier_registry as registry

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "classifier"


def _meta(**overrides: Any) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "schemaVersion": 1,
        "kind": "classifier",
        "arch": "tinycnn-v1",
        "classes": ["a", "b", "c"],
        "inputSize": [32, 96],
        "color": "rgb",
        "pad": 0.05,
        "opset": 17,
        "params": 100,
        "windowSize": {"median": [77, 255], "p10": [42, 57], "p90": [102, 256]},
        "metrics": {"valAccuracy": 0.9, "trainAccuracy": 0.99},
        "createdAt": "2026-12-03T10:20:00",
    }
    meta.update(overrides)
    return meta


def _onnx(tmp_path: Path, payload: bytes = b"onnx-bytes") -> Path:
    path = tmp_path / "src.onnx"
    path.write_bytes(payload)
    return path


def test_directory_follows_config_dir() -> None:
    assert registry.classifier_dir() == Path(config_dir()) / "classifiers"
    assert registry.onnx_path("m").name == "m.onnx"
    assert registry.meta_path("m").name == "m.json"
    assert registry.report_path("m").name == "m.report.json"


@pytest.mark.parametrize("bad", ["", "  ", "a b", "中文", "a/b", "..\\x", "x.report", None, 3])
def test_validate_name_rejects_bad_names(bad: object) -> None:
    with pytest.raises(ValueError):
        registry.validate_name(bad)


def test_empty_registry_lists_nothing_and_does_not_create_dir() -> None:
    assert registry.list_models() == []
    assert registry.read_meta("nope") is None
    assert registry.read_meta("../evil") is None
    assert registry.read_report("nope") is None
    assert not registry.classifier_dir().exists()
    assert registry.remove("nope") is False


def test_register_roundtrip(tmp_path: Path) -> None:
    detail = registry.register("cls-1", _onnx(tmp_path), _meta(), {"method": "classifier", "val": {"accuracy": 0.9}})
    assert detail["name"] == "cls-1"
    assert detail["classes"] == ["a", "b", "c"]
    assert detail["inputSize"] == [32, 96]
    assert detail["color"] == "rgb"
    assert detail["pad"] == 0.05
    assert detail["windowSize"]["median"] == [77, 255]
    assert detail["metrics"] == {"valAccuracy": 0.9, "trainAccuracy": 0.99}
    assert detail["params"] == 100
    assert detail["createdAt"] == "2026-12-03T10:20:00"
    assert "sizeMb" in detail

    directory = registry.classifier_dir()
    assert sorted(path.name for path in directory.iterdir()) == ["cls-1.json", "cls-1.onnx", "cls-1.report.json"]
    assert (directory / "cls-1.onnx").read_bytes() == b"onnx-bytes"
    assert registry.read_meta("cls-1") == _meta()
    assert registry.read_report("cls-1") == {"method": "classifier", "val": {"accuracy": 0.9}}
    assert registry.list_models() == [detail]


def test_register_accepts_json_paths_and_skips_report(tmp_path: Path) -> None:
    meta_file = tmp_path / "meta.json"
    meta_file.write_text(json.dumps(_meta(), ensure_ascii=False), encoding="utf-8")
    registry.register("from-files", _onnx(tmp_path), meta_file)
    assert not registry.report_path("from-files").exists()
    assert registry.read_report("from-files") is None
    assert [item["name"] for item in registry.list_models()] == ["from-files"]


def test_register_rejects_conflict_missing_files_and_bad_meta(tmp_path: Path) -> None:
    registry.register("dup", _onnx(tmp_path), _meta())
    with pytest.raises(ValueError, match="已存在"):
        registry.register("dup", _onnx(tmp_path), _meta())
    with pytest.raises(ValueError, match="不存在"):
        registry.register("x", tmp_path / "missing.onnx", _meta())
    with pytest.raises(ValueError, match="元数据不合法"):
        registry.register("x", _onnx(tmp_path), _meta(inputSize=[50, 50]))
    with pytest.raises(ValueError, match="不是合法"):
        registry.register("x", _onnx(tmp_path), tmp_path / "missing.json")
    assert [item["name"] for item in registry.list_models()] == ["dup"]
    assert not registry.name_taken("x")


@pytest.mark.parametrize(
    "overrides",
    [
        {"schemaVersion": 2},
        {"kind": "detector"},
        {"classes": []},
        {"classes": ["a", "a"]},
        {"classes": ["a", ""]},
        {"classes": "abc"},
        {"inputSize": [48, 32]},
        {"inputSize": [32]},
        {"inputSize": [32.0, 96.0]},
        {"color": "hsv"},
        {"pad": 0.31},
        {"pad": -0.01},
        {"pad": True},
        {"pad": "0.05"},
    ],
)
def test_validate_meta_rejects(overrides: dict[str, Any]) -> None:
    assert registry.validate_meta(_meta(**overrides)) is None


def test_validate_meta_accepts_all_allowed_sizes_and_gray() -> None:
    for size in registry.INPUT_SIZES:
        assert registry.validate_meta(_meta(inputSize=list(size), color="gray", pad=0.0)) is not None
    assert registry.validate_meta("nope") is None


def test_read_meta_ignores_broken_or_orphan_files(tmp_path: Path) -> None:
    registry.register("good", _onnx(tmp_path), _meta())
    directory = registry.classifier_dir()
    (directory / "corrupt.json").write_text("{not json", encoding="utf-8")
    (directory / "corrupt.onnx").write_bytes(b"x")
    (directory / "nomodel.json").write_text(json.dumps(_meta()), encoding="utf-8")  # 没有 .onnx
    (directory / "badmeta.json").write_text(json.dumps(_meta(classes=[])), encoding="utf-8")
    (directory / "badmeta.onnx").write_bytes(b"x")
    assert registry.read_meta("corrupt") is None
    assert registry.read_meta("nomodel") is None
    assert registry.read_meta("badmeta") is None
    assert [item["name"] for item in registry.list_models()] == ["good"]


def test_report_file_is_not_listed_as_a_model(tmp_path: Path) -> None:
    registry.register("m", _onnx(tmp_path), _meta(), {"x": 1})
    assert [item["name"] for item in registry.list_models()] == ["m"]


def test_remove_deletes_all_three_files(tmp_path: Path) -> None:
    registry.register("m", _onnx(tmp_path), _meta(), {"x": 1})
    registry.register("keep", _onnx(tmp_path), _meta())
    assert registry.remove("m") is True
    assert sorted(path.name for path in registry.classifier_dir().iterdir()) == ["keep.json", "keep.onnx"]
    assert registry.remove("m") is False
    with pytest.raises(ValueError):
        registry.remove("../keep")


def test_choose_name_dedups_and_defaults() -> None:
    assert registry.choose_name("mine") == "mine"
    directory = registry.classifier_dir()
    directory.mkdir(parents=True)
    (directory / "mine.onnx").write_bytes(b"x")
    assert registry.choose_name("mine") == "mine-2"
    (directory / "mine-2.report.json").write_text("{}", encoding="utf-8")
    assert registry.choose_name("mine") == "mine-3"
    assert registry.choose_name("", "cls", stamp="20261203-1020") == "cls-20261203-1020"
    (directory / "cls-20261203-1020.json").write_text("{}", encoding="utf-8")
    assert registry.choose_name("", "cls", stamp="20261203-1020") == "cls-20261203-1020-2"
    with pytest.raises(ValueError):
        registry.choose_name("bad name")


def test_detail_drops_malformed_optional_fields(tmp_path: Path) -> None:
    meta = _meta(windowSize={"median": [1, 2]}, metrics={"valAccuracy": "x"}, params=True, createdAt=" ")
    detail = registry.register("odd", _onnx(tmp_path), meta)
    for key in ("windowSize", "metrics", "params", "createdAt"):
        assert key not in detail


# --------------------------------------------------------------------------- #
# fixture（WP-B 依赖）
# --------------------------------------------------------------------------- #


def test_fixture_metadata_is_valid_and_matches_contract() -> None:
    meta = json.loads((FIXTURES / "tiny-cls.json").read_text(encoding="utf-8"))
    assert registry.validate_meta(meta) is not None
    assert len(meta["classes"]) == 15
    assert meta["inputSize"] == [32, 96]
    assert meta["input"]["name"] == "input" and meta["output"]["name"] == "logits"
    assert meta["opset"] == 17
    assert meta["input"]["normalizedInModel"] is True


def test_fixture_registers_and_runs(tmp_path: Path) -> None:
    detail = registry.register("tiny-cls", FIXTURES / "tiny-cls.onnx", FIXTURES / "tiny-cls.json")
    assert detail["classes"][-1] == "小王" and len(detail["classes"]) == 15
    ort = pytest.importorskip("onnxruntime")
    np = pytest.importorskip("numpy")
    session = ort.InferenceSession(str(registry.onnx_path("tiny-cls")), providers=["CPUExecutionProvider"])
    (inp,) = session.get_inputs()
    (out,) = session.get_outputs()
    assert inp.name == "input" and list(inp.shape[1:]) == [3, 96, 32] and inp.type == "tensor(float)"
    assert out.name == "logits" and out.shape[1] == 15
    logits = session.run(None, {"input": np.random.default_rng(0).random((5, 3, 96, 32), dtype="float32")})[0]
    assert logits.shape == (5, 15)
