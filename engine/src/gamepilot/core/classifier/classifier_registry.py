"""分类器登记表：`config_dir()/classifiers/<name>.{onnx,json,report.json}`。

契约 C2（训练端写入、推理端读取）：

- `<name>.onnx`：输入 `input` `[N,3|1,H,W]` float32 0-1 RGB（归一化已写进模型），
  输出 `logits` `[N,C]`，opset 17；
- `<name>.json`：元数据（`schemaVersion: 1, kind: "classifier"`，见 `read_meta`）；它**最后**写入，
  所以「有合法的 json + onnx」才算登记完成；
- `<name>.report.json`：训练报告（含混淆矩阵），可选。

不放进 YOLO 组件的 `models/`：组件升级会换版本目录，而分类器不依赖组件。
读取一律校验、不猜测：缺字段 / 损坏 / `.onnx` 不在 = `read_meta` 返回 None。
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

from ...config import config_dir

logger = logging.getLogger("gamepilot.classifier.registry")

SCHEMA_VERSION = 1
KIND = "classifier"
ARCH = "tinycnn-v1"
#: 允许的输入尺寸 `(宽, 高)`
INPUT_SIZES: tuple[tuple[int, int], ...] = ((48, 48), (32, 96), (64, 64), (96, 32))
COLORS = ("rgb", "gray")
MAX_PAD = 0.3
NAME_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
REPORT_SUFFIX = ".report"


def classifier_dir() -> Path:
    """`config_dir()/classifiers`（不自动创建；写入时才建）。"""
    return Path(config_dir()) / "classifiers"


def validate_name(name: object) -> str:
    """分类器名：字母/数字/点/下划线/连字符；不允许以 `.report` 结尾（会和报告文件名冲突）。"""
    value = name.strip() if isinstance(name, str) else ""
    if not value:
        raise ValueError("分类器名不能为空")
    if not NAME_RE.fullmatch(value):
        raise ValueError("分类器名只能包含字母、数字、点、下划线、连字符（不能有空格/中文/路径分隔符）")
    if value.endswith(REPORT_SUFFIX):
        raise ValueError(f"分类器名不能以 {REPORT_SUFFIX} 结尾")
    return value


def onnx_path(name: str) -> Path:
    return classifier_dir() / f"{validate_name(name)}.onnx"


def meta_path(name: str) -> Path:
    return classifier_dir() / f"{validate_name(name)}.json"


def report_path(name: str) -> Path:
    return classifier_dir() / f"{validate_name(name)}.report.json"


def name_taken(name: str) -> bool:
    """任何一个同名产物存在就算占用（重名加 `-2` 用）。"""
    value = validate_name(name)
    directory = classifier_dir()
    return any((directory / f"{value}{suffix}").exists() for suffix in (".onnx", ".json", ".report.json"))


def choose_name(requested: str, default_prefix: str = "cls", *, stamp: str | None = None) -> str:
    """显式名重名时加 `-2`/`-3`；缺省 `<prefix>-<YYYYmmdd-HHMM>`（同样去重）。"""
    import time

    if requested.strip():
        base = validate_name(requested)
    else:
        base = f"{default_prefix}-{stamp or time.strftime('%Y%m%d-%H%M')}"
    candidate = base
    index = 2
    while name_taken(candidate):
        candidate = f"{base}-{index}"
        index += 1
    return candidate


# --------------------------------------------------------------------------- #
# 元数据校验
# --------------------------------------------------------------------------- #


def _number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _pair(value: object) -> tuple[int, int] | None:
    if (
        isinstance(value, (list, tuple))
        and len(value) == 2
        and all(isinstance(item, int) and not isinstance(item, bool) for item in value)
    ):
        return int(value[0]), int(value[1])
    return None


def validate_meta(meta: object) -> dict[str, Any] | None:
    """元数据合法返回原对象，否则 None（不修复、不猜）。"""
    if not isinstance(meta, dict):
        return None
    if meta.get("schemaVersion") != SCHEMA_VERSION or meta.get("kind") != KIND:
        return None
    classes = meta.get("classes")
    if (
        not isinstance(classes, list)
        or not classes
        or not all(isinstance(item, str) and item.strip() for item in classes)
        or len(set(classes)) != len(classes)
    ):
        return None
    size = _pair(meta.get("inputSize"))
    if size is None or size not in INPUT_SIZES:
        return None
    if meta.get("color") not in COLORS:
        return None
    pad = meta.get("pad")
    if not _number(pad) or not 0 <= float(pad) <= MAX_PAD:
        return None
    return meta


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("分类器登记读取失败（按未登记处理）：%s", path)
        return None
    return payload if isinstance(payload, dict) else None


def read_meta(name: str) -> dict[str, Any] | None:
    """合法登记返回元数据 dict（原样）；缺字段/损坏/`.onnx` 不存在/名字非法 = None。"""
    try:
        meta_file, model_file = meta_path(name), onnx_path(name)
    except ValueError:
        return None
    if not meta_file.is_file() or not model_file.is_file():
        return None
    raw = _read_json(meta_file)
    if raw is None or validate_meta(raw) is None:
        logger.warning("分类器登记不合法（按未登记处理）：%s", meta_file)
        return None
    return raw


def read_report(name: str) -> dict[str, Any] | None:
    """训练报告；不存在/损坏 = None。"""
    try:
        path = report_path(name)
    except ValueError:
        return None
    return _read_json(path) if path.is_file() else None


def _detail(name: str, meta: dict[str, Any]) -> dict[str, Any]:
    """`ClassifierDetail`（docs/rpc.md `classifier.models`）。"""
    width, height = _pair(meta["inputSize"]) or (0, 0)
    detail: dict[str, Any] = {
        "name": name,
        "classes": list(meta["classes"]),
        "inputSize": [width, height],
        "color": meta["color"],
        "pad": float(meta["pad"]),
    }
    window = meta.get("windowSize")
    if isinstance(window, dict):
        clean: dict[str, list[int | float]] = {}
        for key in ("median", "p10", "p90"):
            value = window.get(key)
            if isinstance(value, (list, tuple)) and len(value) == 2 and all(_number(item) for item in value):
                clean[key] = [value[0], value[1]]
        if len(clean) == 3:
            detail["windowSize"] = clean
    metrics = meta.get("metrics")
    if isinstance(metrics, dict):
        clean_metrics = {
            key: float(metrics[key]) for key in ("valAccuracy", "trainAccuracy") if _number(metrics.get(key))
        }
        if clean_metrics:
            detail["metrics"] = clean_metrics
    created = meta.get("createdAt")
    if isinstance(created, str) and created.strip():
        detail["createdAt"] = created
    with contextlib.suppress(OSError):
        detail["sizeMb"] = round(onnx_path(name).stat().st_size / (1024 * 1024), 2)
    params = meta.get("params")
    if isinstance(params, int) and not isinstance(params, bool):
        detail["params"] = params
    return detail


def list_models() -> list[dict[str, Any]]:
    """所有合法登记的 `ClassifierDetail`，按名字排序；非法/半成品静默跳过。"""
    directory = classifier_dir()
    try:
        names = sorted(
            path.stem
            for path in directory.glob("*.json")
            if not path.name.endswith(f"{REPORT_SUFFIX}.json") and path.is_file()
        )
    except OSError:
        return []
    models: list[dict[str, Any]] = []
    for name in names:
        meta = read_meta(name)
        if meta is not None:
            models.append(_detail(name, meta))
    return models


# --------------------------------------------------------------------------- #
# 写入 / 删除
# --------------------------------------------------------------------------- #


def _atomic_copy(source: Path, destination: Path) -> None:
    fd, temporary = tempfile.mkstemp(prefix=destination.name + ".", suffix=".tmp", dir=destination.parent)
    os.close(fd)
    try:
        shutil.copyfile(source, temporary)
        os.replace(temporary, destination)
    finally:
        with contextlib.suppress(OSError):
            os.remove(temporary)


def _atomic_write_json(payload: dict[str, Any], destination: Path) -> None:
    fd, temporary = tempfile.mkstemp(prefix=destination.name + ".", suffix=".tmp", dir=destination.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
        os.replace(temporary, destination)
    finally:
        with contextlib.suppress(OSError):
            os.remove(temporary)


def _load_payload(source: dict[str, Any] | str | Path, label: str) -> dict[str, Any]:
    if isinstance(source, dict):
        return source
    payload = _read_json(Path(source))
    if payload is None:
        raise ValueError(f"{label}不是合法的 JSON 对象：{source}")
    return payload


def register(
    name: str,
    onnx: str | Path,
    meta: dict[str, Any] | str | Path,
    report: dict[str, Any] | str | Path | None = None,
) -> dict[str, Any]:
    """把训练产物登记进 `classifiers/`（原子写；元数据最后写）。返回 `ClassifierDetail`。

    `meta` / `report` 可以是 dict 或 json 文件路径。名字已被占用报错（调用方先 `choose_name`）。
    """
    clean = validate_name(name)
    source = Path(onnx)
    if not source.is_file():
        raise ValueError(f"分类器模型文件不存在：{source}")
    payload = _load_payload(meta, "分类器元数据")
    if validate_meta(payload) is None:
        raise ValueError("分类器元数据不合法（缺 classes/inputSize/color/pad 或取值不在允许范围）")
    report_payload = _load_payload(report, "分类器训练报告") if report is not None else None
    if name_taken(clean):
        raise ValueError(f"分类器「{clean}」已存在")
    directory = classifier_dir()
    directory.mkdir(parents=True, exist_ok=True)
    _atomic_copy(source, directory / f"{clean}.onnx")
    if report_payload is not None:
        _atomic_write_json(report_payload, directory / f"{clean}.report.json")
    _atomic_write_json(payload, directory / f"{clean}.json")
    stored = read_meta(clean)
    if stored is None:  # 自己写出的登记必须可读
        raise RuntimeError(f"分类器登记写入后不可读：{directory / (clean + '.json')}")
    return _detail(clean, stored)


def remove(name: str) -> bool:
    """删除 `<name>` 的三个文件；一个都不存在返回 False。"""
    clean = validate_name(name)
    directory = classifier_dir()
    removed = False
    # 元数据先删：中途失败时不会留下「登记了却没有模型」的假登记。
    for suffix in (".json", ".report.json", ".onnx"):
        path = directory / f"{clean}{suffix}"
        try:
            path.unlink()
            removed = True
        except FileNotFoundError:
            continue
    return removed
