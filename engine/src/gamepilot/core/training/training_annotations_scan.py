"""Read only explicit annotation documents, never graph recognizer references."""

from __future__ import annotations

import json
import math
import os
from collections.abc import Callable
from typing import Any

from ..workflow_annotations import ANNOTATIONS_DIR, ANNOTATIONS_FILE, image_path

#: `populate(progress=...)` 的相位；scan 只读文档，hash 才真正读图片。
PHASE_SCAN = "scan"
PHASE_HASH = "hash"

#: (phase, completed, total)；真实计数，不做时间推进。
ProgressCallback = Callable[[str, int | None, int | None], None]


def documents(root: str):
    for current, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not d.startswith("."))
        if ANNOTATIONS_FILE in files:
            yield os.path.join(current, ANNOTATIONS_FILE)


def _group(entry: Any) -> str | None:
    """来源组：显式 group（快照写入）> 录像 id（ec:）> None（调用方按工作流名兜底）。"""
    group = entry.get("group")
    if isinstance(group, str) and group.strip():
        return group.strip()
    recording = entry.get("recordingId")
    if isinstance(recording, str) and recording.strip():
        return f"rec:{recording.strip()}"
    return None


def _frame_index(entry: Any) -> int | None:
    value = entry.get("frameIndex")
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def populate(
    scan: Any,
    workflow_type: Any,
    example_type: Any,
    file_hash: Any,
    display: Any,
    name_of: Any,
    progress: ProgressCallback | None = None,
) -> None:
    """扫描 + hash；`progress` 收到真实进度（scan 文档计数 / hash 图片计数）。

    两遍走：第一遍只读/校验 `annotations.json`，把待 hash 的条目按原顺序攒起来；
    第二遍按**去重后的图片路径**逐张读取 hash（同一张图只读一次，`completed/total`
    与真实读取集合一致）。图片缺失也计入待读集合（读取尝试失败同样算处理过）。
    """

    def report(phase: str, completed: int | None = None, total: int | None = None) -> None:
        if progress is not None:
            progress(phase, completed, total)

    paths = list(documents(scan.root))
    report(PHASE_SCAN, 0, len(paths))
    found = bool(paths)
    # 待 hash 条目：保持原来的遍历顺序，hash 阶段再按去重路径读一次。
    pending: list[tuple[dict[str, Any], str, str, tuple[float, float, float, float], int | None, str | None, int | None]] = []
    records: list[dict[str, Any]] = []
    for index, path in enumerate(paths, start=1):
        root = os.path.dirname(path)
        name = name_of(scan.root, root)
        record: dict[str, Any] = {"name": name, "path": root, "examples": 0}
        records.append(record)
        try:
            with open(path, encoding="utf-8") as handle:
                data = json.load(handle)
            groups = data.get("groups")
            if not isinstance(groups, dict):
                raise ValueError("groups 必须是对象")
        except (OSError, ValueError, AttributeError) as exc:
            scan.warn(f"跳过无法解析的 {display(scan.root, path)}：{exc}")
            report(PHASE_SCAN, index, len(paths))
            continue
        for owner, entries in groups.items():
            if not isinstance(entries, list):
                scan.warn(f"标注组「{owner}」格式不对，已跳过")
                continue
            for entry in entries:
                try:
                    rect = entry["rect"]
                    if (
                        not isinstance(rect, (list, tuple))
                        or len(rect) != 4
                        or any(
                            isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in rect
                        )
                        or rect[2] <= 0
                        or rect[3] <= 0
                    ):
                        raise ValueError("标注框不合法")
                    rect = tuple(float(v) for v in rect)
                    label = str(entry.get("label") or owner).strip()
                    template = image_path(root, entry["template"])
                except (KeyError, TypeError, ValueError) as exc:
                    scan.warn(f"标注「{owner}」（{name}）格式不对，已跳过：{exc}")
                    continue
                snapshot_id = entry.get("snapshotImageId")
                identity_id = (
                    snapshot_id
                    if isinstance(snapshot_id, int) and not isinstance(snapshot_id, bool) and snapshot_id >= 0
                    else None
                )
                pending.append((record, label, template, rect, identity_id, _group(entry), _frame_index(entry)))
        report(PHASE_SCAN, index, len(paths))

    # hash 阶段：按首次出现顺序去重，每张真实图片只读一次。
    ordered: list[str] = []
    seen_paths: set[str] = set()
    for _record, _label, template, _rect, _identity, _group_id, _frame in pending:
        if template not in seen_paths:
            seen_paths.add(template)
            ordered.append(template)
    scan.hash_total = len(ordered)
    digests: dict[str, str | None] = {}
    if ordered:
        report(PHASE_HASH, 0, len(ordered))
        for index, template in enumerate(ordered, start=1):
            digests[template] = file_hash(template)
            report(PHASE_HASH, index, len(ordered))

    referenced: set[str] = set()
    seen_by_source: dict[str, set[tuple[str, str, tuple[float, float, float, float]]]] = {}
    for record, label, template, rect, identity_id, group_id, frame_index in pending:
        referenced.add(os.path.realpath(template))
        digest = digests[template]
        if digest is None:
            scan.warn(f"标注图片缺失：{display(scan.root, template)}")
        # Snapshot pool IDs identify frames, not their content-addressed PNG assets.
        identity = f"snapshot:{display(scan.root, record['path'])}:{identity_id}" if identity_id is not None else digest
        # Deduplicate only within a source: source filters run after scanning.
        # Identical assets in another source must retain its boxes and provenance.
        source_seen = seen_by_source.setdefault(record["path"], set())
        key = (identity or template, label, rect)
        if key in source_seen:
            continue
        source_seen.add(key)
        scan.examples.append(
            example_type(
                label=label,
                workflow=record["name"],
                workflow_path=record["path"],
                template=template,
                rect=rect,
                image_hash=digest,
                image_identity=identity,
                group=group_id or f"wf:{record['name']}",
                frame_index=frame_index,
            )
        )
        record["examples"] += 1

    for record in records:
        scan.workflows.append(workflow_type(name=record["name"], path=record["path"], examples=record["examples"]))
    # 引用集合是全局的（与原实现一致）：每个工作流目录里没被任何标注引用的 png 计一次。
    for record in records:
        directory = os.path.join(record["path"], ANNOTATIONS_DIR)
        if os.path.isdir(directory):
            scan.orphan_images += sum(
                os.path.realpath(os.path.join(directory, item)) not in referenced
                for item in os.listdir(directory)
                if item.endswith(".png")
            )
    if not found:
        scan.warn("工作区里没有找到 annotations.json（请先保存训练标注；参考样本不用于训练）")
    scan.workflows.sort(key=lambda item: item.name)
