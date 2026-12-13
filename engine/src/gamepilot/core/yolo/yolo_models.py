"""模型登记表：`models/<name>.json` 是模型类型的唯一事实来源。

为什么不再"按文件名猜/按空值兜底"：模型类型是**行为语义**（类别由提示定义，还是
固定在权重里），不是文件名或框架名能可靠表达的。现在只有两条路径产生登记：

- **训练注册**：训练任务已知产物是固定类别模型，写 `modelType="fixed"` + `classes`；
- **权重检查**：worker 加载权重后上报实际能力（是否支持提示向量）与权重类别名，
  engine 写回登记；导入模型、首次加载、模型切换都走这一条。

任何 `.pt` 没有合法登记就是"未登记"（`registered=False`）：UI 必须显式展示，
不能退回任何猜测。登记与权重不一致时以权重为准并覆盖登记（登记是检查结果的缓存）。

登记结构（schemaVersion=2）::

    {
      "schemaVersion": 2,
      "modelType": "prompt" | "fixed",
      "classes": ["..."],              # fixed 的权重类别名；prompt 恒为 []
      "source": "trained" | "imported" | "inspected",
      "inspectedAt": "2026-11-11T12:00:00",
      "metrics": {...}, "base": "...", "createdAt": "...", "parentModel": "..."
    }

旧版本写过 `modelType: "yoloe" | "detect"`，读取时单向迁移为 `prompt | fixed`，
不再写回旧值。
"""

from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path
from typing import Any

logger = logging.getLogger("gamepilot.yolo.models")

MODEL_TYPE_PROMPT = "prompt"
MODEL_TYPE_FIXED = "fixed"
MODEL_TYPES = frozenset({MODEL_TYPE_PROMPT, MODEL_TYPE_FIXED})
SCHEMA_VERSION = 2
#: 旧登记值：只读迁移，不再写入。
_LEGACY_TYPES = {"yoloe": MODEL_TYPE_PROMPT, "detect": MODEL_TYPE_FIXED}
#: 登记里原样保留、透传到 model.list 的附加字段。
_EXTRA_FIELDS = ("metrics", "base", "createdAt", "epochs", "device", "source", "role")
#: `role` 只认这些值（缺省 = 普通检测器）：locator = 定位+分类器方案里的单类定位器。
ROLES = frozenset({"locator"})


def _normalize_type(value: object) -> str:
    raw = str(value or "").strip().lower()
    return _LEGACY_TYPES.get(raw, raw if raw in MODEL_TYPES else "")


def _strict_type(value: object) -> str:
    """写入端只接受新值（prompt/fixed），不再写 yoloe/detect。"""
    raw = str(value or "").strip().lower()
    if raw not in MODEL_TYPES:
        raise ValueError(f"模型类型不合法：{value!r}（只能是 prompt / fixed）")
    return raw


def _normalize_classes(value: object) -> list[str] | None:
    """合法类别名列表；非法（不是字符串数组）返回 None。"""
    if not isinstance(value, list):
        return None
    classes = [str(item).strip() for item in value if str(item).strip()]
    return classes if len(classes) == len(value) else None


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("模型登记读取失败（按未登记处理）：%s", path)
        return None
    return payload if isinstance(payload, dict) else None


def meta_path(directory: Path, name: str) -> Path:
    return directory / f"{Path(name).stem}.json"


def _payload(meta: dict[str, Any]) -> dict[str, Any]:
    model_type = _normalize_type(meta.get("modelType"))
    if model_type == MODEL_TYPE_PROMPT:
        classes: list[str] = []
    else:
        classes = _normalize_classes(meta.get("classes")) or []
    payload: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "modelType": model_type,
        "classes": classes,
    }
    for key in _EXTRA_FIELDS:
        value = meta.get(key)
        if key == "metrics":
            if isinstance(value, dict):
                payload[key] = value
        elif key == "role":
            if value in ROLES:
                payload[key] = value
        elif isinstance(value, (str, int, float)) and not isinstance(value, bool) and str(value).strip():
            payload[key] = value
    inspected_at = str(meta.get("inspectedAt") or "").strip()
    if inspected_at:
        payload["inspectedAt"] = inspected_at
    parent = str(meta.get("parentModel") or meta.get("parent") or "").strip()
    if parent:
        payload["parentModel"] = parent
    return payload


def read_meta(directory: Path, name: str) -> dict[str, Any] | None:
    """读取并校验登记；没有合法登记返回 None（调用方必须按"未登记"处理）。"""
    path = meta_path(directory, name)
    if not path.is_file():
        return None
    raw = _read_json(path)
    if raw is None:
        return None
    model_type = _normalize_type(raw.get("modelType"))
    if not model_type:
        logger.warning("模型登记缺少合法 modelType（按未登记处理）：%s", path)
        return None
    if model_type == MODEL_TYPE_FIXED:
        classes = _normalize_classes(raw.get("classes"))
        if not classes:
            logger.warning("固定类别模型登记缺少类别（按未登记处理）：%s", path)
            return None
    detail = _payload(raw)
    detail["registered"] = True
    return detail


def model_type(directory: Path, name: str) -> str:
    """已登记返回 prompt/fixed，未登记返回空字符串（绝不猜测）。"""
    meta = read_meta(directory, name)
    return str(meta["modelType"]) if meta else ""


def write_meta(
    directory: Path,
    name: str,
    *,
    model_type: str,
    classes: list[str] | None = None,
    source: str | None = None,
    inspected: bool = False,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """写入登记（合并保留已有附加字段）。`model_type` 必须是 prompt/fixed。"""
    clean_type = _strict_type(model_type)
    clean_classes = _normalize_classes(list(classes or [])) or []
    if clean_type == MODEL_TYPE_FIXED and not clean_classes:
        raise ValueError("固定类别模型必须带类别名（classes 不能为空）")
    if clean_type == MODEL_TYPE_PROMPT:
        clean_classes = []

    existing = read_meta(directory, name) or {}
    previous_type = str(existing.get("modelType") or "")
    previous_classes = list(existing.get("classes") or [])
    if existing and (previous_type != clean_type or previous_classes != clean_classes):
        logger.warning(
            "模型登记与权重不一致，按权重更新：%s（%s/%s -> %s/%s）",
            name,
            previous_type or "?",
            previous_classes,
            clean_type,
            clean_classes,
        )

    merged: dict[str, Any] = {
        key: existing[key] for key in _EXTRA_FIELDS if key in existing
    }
    parent = str(existing.get("parentModel") or "").strip()
    if parent:
        merged["parentModel"] = parent
    merged["modelType"] = clean_type
    merged["classes"] = clean_classes
    if source:
        merged["source"] = source
    merged.setdefault("createdAt", time.strftime("%Y-%m-%dT%H:%M:%S"))
    if extra:
        merged.update(extra)
    if inspected:
        merged["inspectedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S")

    directory.mkdir(parents=True, exist_ok=True)
    path = meta_path(directory, name)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(
        json.dumps(_payload(merged), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temp, path)
    meta = read_meta(directory, name)
    if meta is None:  # 自己写出的登记必须可读；不然说明字段拼错了
        raise RuntimeError(f"模型登记写入后不可读：{path}")
    return meta


def record_inspection(directory: Path, name: str, model_type: str, classes: list[str]) -> dict[str, Any]:
    """把 worker 的权重检查结果写回登记（登记是检查结果的缓存，权重优先）。"""
    clean_type = _strict_type(model_type)
    if clean_type == MODEL_TYPE_FIXED and not [item for item in classes if str(item).strip()]:
        raise ValueError(f"模型「{name}」权重没有类别名（names 为空），不能按固定类别使用")
    return write_meta(directory, name, model_type=clean_type, classes=classes, inspected=True)


def model_details(directory: Path) -> dict[str, dict[str, Any]]:
    """模型目录里每个 .pt 的登记详情；未登记的显式 `registered=False`。"""
    details: dict[str, dict[str, Any]] = {}
    try:
        names = sorted(path.name for path in directory.glob("*.pt"))
    except OSError:
        return details
    for name in names:
        try:
            size_mb = round((directory / name).stat().st_size / (1024 * 1024), 1)
        except OSError:
            size_mb = 0.0
        meta = read_meta(directory, name)
        if meta is None:
            details[name] = {"name": name, "registered": False, "sizeMb": size_mb}
            continue
        detail: dict[str, Any] = {
            "name": name,
            "registered": True,
            "modelType": meta["modelType"],
            "classes": meta["classes"],
            "sizeMb": size_mb,
        }
        metrics = meta.get("metrics")
        if isinstance(metrics, dict):
            clean_metrics = {
                str(key): float(value)
                for key, value in metrics.items()
                if isinstance(value, (int, float)) and not isinstance(value, bool)
            }
            if clean_metrics:
                detail["metrics"] = clean_metrics
        for key in ("base", "createdAt", "source", "role"):
            value = meta.get(key)
            if isinstance(value, str) and value.strip():
                detail[key] = value
        parent = meta.get("parentModel")
        if isinstance(parent, str) and parent.strip():
            detail["parent"] = parent
        details[name] = detail
    return details
