"""Explicit workflow annotations inspection and YOLO export.

Only annotations.json and annotations/ are training input. Recognizer graph
examples/classes/textPrompts are inference references and are never scanned.
"""

from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

import cv2

from ..image_codec import read_image_file, write_image_file
from . import training_split

#: 每类建议的最少样本数（少于这个数报 blocker）
MIN_IMAGES_PER_CLASS = 20
#: 预览默认页大小/长边/JPEG 质量（默认 12 张，长边 480）
SAMPLE_LIMIT = 12
SAMPLE_MAX_SIDE = 480
SAMPLE_JPEG_QUALITY = 75
#: 自动名识别器：`ai_3` 这类建议改名
_AUTO_LABEL = re.compile(r"^ai_\d+$")


@dataclass(frozen=True)
class _Workflow:
    name: str
    path: str
    yolo_recognizers: int = 0
    examples: int = 0


@dataclass(frozen=True)
class _Example:
    label: str
    workflow: str
    workflow_path: str
    template: str  # 绝对路径
    rect: tuple[float, float, float, float]  # 归一化 x, y, w, h
    note: str | None = None  # 脏 label 归一说明（同类去重后进 classes.notes）
    #: 源图内容 sha1（同一画面跨文件/跨识别器合并用）；图片缺失/读不出为 None
    image_hash: str | None = None
    #: Explicit snapshot frame identity; legacy workflow images still group by content hash.
    image_identity: str | None = None
    #: 来源组（切分验证集用）：`rec:<recordingId>` / `img:<imageId>` / `wf:<工作流>`；None = 按工作流名
    group: str | None = None
    #: 该画面在来源录像里的帧序号（单组时间块切分用）
    frame_index: int | None = None


@dataclass
class _Scan:
    root: str = ""
    workflows: list[_Workflow] = field(default_factory=list)
    examples: list[_Example] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    orphan_images: int = 0
    #: 本次扫描真正需要读取/hash 的去重图片数（progress 的 hash total / complete 用）
    hash_total: int = 0

    def warn(self, message: str) -> None:
        if message not in self.warnings:
            self.warnings.append(message)


@dataclass
class _ClassStats:
    #: 该类出现的不同画面（源图 sha1 集合）——一张画面多框只算一张图
    images: set[str] = field(default_factory=set)
    boxes: int = 0
    workflows: set[str] = field(default_factory=set)
    notes: list[str] = field(default_factory=list)

    def note(self, message: str) -> None:
        if message not in self.notes:
            self.notes.append(message)


def _group_of(example: _Example) -> str:
    return example.group or f"wf:{example.workflow}"


def _split_units(groups: list[tuple[str, list[_Example]]]) -> list[training_split.Unit]:
    """每张画面一个切分单元（来源组取画面第一个框的）。"""
    units: list[training_split.Unit] = []
    for key, examples in groups:
        labels: dict[str, int] = {}
        for example in examples:
            labels[example.label] = labels.get(example.label, 0) + 1
        indexes = [example.frame_index for example in examples if example.frame_index is not None]
        units.append(training_split.Unit(key, _group_of(examples[0]), labels, min(indexes) if indexes else None))
    return units


# --------------------------------------------------------------------------- #
# 扫描
# --------------------------------------------------------------------------- #


def _file_sha1(path: str) -> str | None:
    """源图内容 sha1（一张画面 = 一个 hash；同一截图存成多个文件名也会合并）。"""
    try:
        digest = hashlib.sha1()
        with open(path, "rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def _display(root: str, path: str) -> str:
    """相对工作区根的展示路径（posix 分隔符）；不在根下时退回绝对路径。"""
    try:
        relative = os.path.relpath(path, root)
    except ValueError:  # 不同盘符
        return path
    if relative.startswith(".."):
        return path
    return relative.replace(os.sep, "/")


def _workflow_name(root: str, workflow_dir: str) -> str:
    relative = _display(root, workflow_dir)
    if relative == workflow_dir and os.path.normcase(workflow_dir) != os.path.normcase(root):
        return os.path.basename(workflow_dir)
    if relative == ".":
        return os.path.basename(os.path.abspath(workflow_dir)) or "工作流"
    return relative


def _scan(
    root: str,
    *,
    progress: Callable[[str, int | None, int | None], None] | None = None,
) -> _Scan:
    from .training_annotations_scan import populate

    raw_root = (root or "").strip()
    scan = _Scan(root=os.path.abspath(os.path.expanduser(raw_root)) if raw_root else "")
    if not scan.root or not os.path.isdir(scan.root):
        scan.warn(f"工作区目录不存在：{raw_root or '（空）'}")
        if progress is not None:
            # 没有工作区可枚举：真实计数就是 0/0，不进入 hash 阶段。
            progress("scan", 0, 0)
        return scan
    populate(scan, _Workflow, _Example, _file_sha1, _display, _workflow_name, progress=progress)
    return scan


# --------------------------------------------------------------------------- #
# 体检
# --------------------------------------------------------------------------- #


def _class_stats(scan: _Scan) -> dict[str, _ClassStats]:
    stats: dict[str, _ClassStats] = {}
    auto_labels = {label for label in (example.label for example in scan.examples) if _AUTO_LABEL.match(label)}
    for example in scan.examples:
        item = stats.setdefault(example.label, _ClassStats())
        item.boxes += 1
        if example.image_hash:
            item.images.add(example.image_identity or example.image_hash)
        item.workflows.add(example.workflow)
        if example.note:
            item.note(example.note)
        if example.label in auto_labels:
            item.note("自动名建议改成有意义的类别名")
    return stats


def _ordered_image_groups(scan: _Scan) -> list[tuple[str, list[_Example]]]:
    """按快照帧身份（旧工作流按内容 hash）把标注框聚成一图多框；顺序稳定。

    图片缺失/读不出的示例没有 hash，不能作为训练画面（框数仍计入 totalBoxes 并已有 warning）。
    """
    groups: dict[str, list[_Example]] = {}
    for example in sorted(scan.examples, key=lambda item: (item.label, item.workflow, item.template)):
        if example.image_hash:
            groups.setdefault(example.image_identity or example.image_hash, []).append(example)

    def order(item: tuple[str, list[_Example]]) -> tuple[tuple[str, ...], str]:
        _, examples = item
        return (
            tuple(sorted({example.label for example in examples})),
            min(example.template for example in examples),
        )

    return sorted(groups.items(), key=order)


@dataclass(frozen=True)
class _SampleImage:
    data_url: str
    width: int
    height: int


def _write_export_image(path: str, image: Any, jpeg_options: Sequence[int]) -> bool:
    """导出训练图片：写不进去返回 False，由调用方记 warning 跳过（中文路径也能写）。"""
    try:
        write_image_file(path, image, ext=".jpg", params=jpeg_options)
    except OSError:
        return False
    return True


def _thumbnail(
    path: str, *, max_side: int = SAMPLE_MAX_SIDE, quality: int = SAMPLE_JPEG_QUALITY
) -> _SampleImage | None:
    """源 PNG → 长边 ≤480 的 JPEG dataURL（顺带返回原图宽高，rect 是相对原图的归一化坐标）。"""
    image = read_image_file(path, cv2.IMREAD_COLOR)
    if image is None:
        return None
    height, width = image.shape[:2]
    longest = max(width, height)
    if longest > max_side:
        scale = max_side / longest
        image = cv2.resize(
            image,
            (max(1, round(width * scale)), max(1, round(height * scale))),
            interpolation=cv2.INTER_AREA,
        )
    ok, encoded = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        return None
    data_url = "data:image/jpeg;base64," + base64.b64encode(encoded.tobytes()).decode("ascii")
    return _SampleImage(data_url=data_url, width=width, height=height)


def _preview_samples(
    scan: _Scan,
    groups: list[tuple[str, list[_Example]]],
    *,
    offset: int = 0,
    limit: int = SAMPLE_LIMIT,
    thumbnail_for: Callable[[str], _SampleImage | None] | None = None,
) -> list[dict[str, Any]]:
    """先按每类一张、按类轮转排列画面，再只为当前页生成缩略图。"""
    by_label: dict[str, list[tuple[str, list[_Example]]]] = {}
    for group in groups:
        for label in sorted({example.label for example in group[1]}):
            by_label.setdefault(label, []).append(group)

    ordered: list[list[_Example]] = []
    used: set[str] = set()

    def add(key: str, examples: list[_Example]) -> bool:
        if key in used:
            return False
        used.add(key)
        ordered.append(examples)
        return True

    # 每类先取一张，然后按类轮转；多类共用的画面只出现一次。
    for label in sorted(by_label):
        for key, examples in by_label[label]:
            if add(key, examples):
                break
    pointers = {label: 1 for label in by_label}
    while len(ordered) < len(groups):
        progressed = False
        for label in sorted(by_label):
            candidates = by_label[label]
            while pointers[label] < len(candidates):
                key, examples = candidates[pointers[label]]
                pointers[label] += 1
                if add(key, examples):
                    progressed = True
                    break
        if not progressed:
            break

    chosen: list[dict[str, Any]] = []
    for examples in ordered[offset : offset + limit]:
        primary = examples[0]
        thumbnail = (thumbnail_for or _thumbnail)(primary.template)
        if thumbnail is None:
            continue
        chosen.append(
            {
                "label": primary.label,
                "image": thumbnail.data_url,
                "width": thumbnail.width,
                "height": thumbnail.height,
                "rect": list(primary.rect),
                "source": _display(scan.root, primary.template),
                "boxes": len(examples),
                # 该画面的所有框（前端在缩略图上画框 + 列标注）；顺序稳定：按 (label, rect) 排序
                "boxList": [
                    {"label": example.label, "rect": list(example.rect)}
                    for example in sorted(examples, key=lambda item: (item.label, item.rect))
                ],
            }
        )
    return chosen


def _preview_sources(scan: _Scan) -> list[dict[str, Any]]:
    """数据来源：按工作流聚合「各有多少张、涉及哪些类别」，按工作流名排序（只列有示例的）。"""
    grouped: dict[str, dict[str, Any]] = {}
    for workflow in scan.workflows:
        grouped[workflow.name] = {"workflow": workflow.name, "path": workflow.path, "examples": 0, "classes": set()}
    for example in scan.examples:
        entry = grouped.get(example.workflow)
        if entry is None:
            continue
        entry["examples"] = int(entry["examples"]) + 1
        classes = entry["classes"]
        if isinstance(classes, set):
            classes.add(example.label)
    sources: list[dict[str, Any]] = []
    for entry in grouped.values():
        if int(entry["examples"]) <= 0:
            continue
        classes = entry["classes"]
        sources.append(
            {
                "workflow": entry["workflow"],
                "path": entry["path"],
                "examples": entry["examples"],
                "classes": sorted(str(label) for label in classes) if isinstance(classes, set) else [],
            }
        )
    return sorted(sources, key=lambda item: str(item["workflow"]))


def preview(
    root: str,
    *,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
    sample_offset: int = 0,
    sample_limit: int = SAMPLE_LIMIT,
    progress: Callable[[str, int | None, int | None], None] | None = None,
    method: str = "yolo",
) -> dict[str, Any]:
    """训练数据体检：返回画面/框统计 / warnings / blockers / ready（不抛数据层错误）。

    `method="classifier"` 时 blockers 按「框数」口径（见 `training_classifier_dataset.classifier_blockers`）。

    快照按图片池 ID 区分画面，旧工作流按源图内容合并：一张截图框了 3 个目标只算 1 张图、
    3 个框；`totalImages` 是画面数，`totalBoxes` 是框数。
    `classes` / `sources` 与导出使用相同筛选规则；None 表示全部，空数组表示不选。
    `sample_offset` / `sample_limit` 只分页缩略图，不改变所选范围统计；默认 0 / 12，页大小 1..100。

    `progress(phase, completed, total)` 只报真实阶段：`scan`（读文档数）、`hash`
    （逐张读并 hash 的去重图片数）、`complete`（整份体检成功即将返回时一次）。
    """
    scan = _scan(root, progress=progress)
    result = _preview_scan(
        scan,
        classes=classes,
        sources=sources,
        sample_offset=sample_offset,
        sample_limit=sample_limit,
        method=method,
    )
    if progress is not None:
        progress("complete", scan.hash_total, scan.hash_total)
    return result


def _preview_scan(
    scan: _Scan,
    *,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
    sample_offset: int = 0,
    sample_limit: int = SAMPLE_LIMIT,
    thumbnail_for: Callable[[str], _SampleImage | None] | None = None,
    method: str = "yolo",
) -> dict[str, Any]:
    """Shared diagnostics for disk scans and validated in-memory snapshots."""
    if isinstance(sample_offset, bool) or not isinstance(sample_offset, int) or sample_offset < 0:
        raise ValueError("sampleOffset 必须是非负整数")
    if isinstance(sample_limit, bool) or not isinstance(sample_limit, int) or not 1 <= sample_limit <= 100:
        raise ValueError("sampleLimit 必须是 1..100 之间的整数")
    _filter_examples(scan, classes, sources)
    groups = _ordered_image_groups(scan)
    stats = _class_stats(scan)

    class_summaries: list[dict[str, Any]] = []
    for label in sorted(stats):
        item = stats[label]
        class_summaries.append(
            {
                "label": label,
                "images": len(item.images),
                "boxes": item.boxes,
                "workflowCount": len(item.workflows),
                "notes": list(item.notes),
            }
        )

    total_images = len(groups)
    total_boxes = len(scan.examples)

    blockers: list[str] = []
    hard_blockers: list[str] = []
    if total_boxes == 0:
        blockers.append("没有找到训练标注（请先保存标注；参考样本不用于训练）")
    elif total_images == 0:
        blockers.append("示例图片都缺失/读不出，无法用于训练（先补回 annotations 里的标注图片）")
    if method == "classifier":
        from .training_classifier_dataset import classifier_blockers

        soft, hard_blockers = classifier_blockers({label: item.boxes for label, item in stats.items()})
        blockers.extend(hard_blockers + soft)
    else:
        for label in sorted(stats):
            image_count = len(stats[label].images)
            if image_count < MIN_IMAGES_PER_CLASS:
                blockers.append(f"类别「{label}」只有 {image_count} 张画面（建议 ≥20）")

    if any(len(examples) > 1 for _, examples in groups):
        scan.warn(f"同一画面有多个框：共 {total_images} 张图 / {total_boxes} 个框（按一张图多框处理）")
    if scan.orphan_images:
        scan.warn(f"有 {scan.orphan_images} 张标注图片没有被任何标注引用（仅提示，可清理）")

    return {
        "root": scan.root,
        "classes": class_summaries,
        "totalImages": total_images,
        "totalBoxes": total_boxes,
        "workflows": [
            {
                "name": workflow.name,
                "path": workflow.path,
                "yoloRecognizers": workflow.yolo_recognizers,
                "examples": workflow.examples,
            }
            for workflow in scan.workflows
        ],
        # 训练弹窗展示训练集（每张画面一条，`boxes` = 这张图上有几个框）与数据来源
        "samples": _preview_samples(
            scan,
            groups,
            offset=sample_offset,
            limit=sample_limit,
            thumbnail_for=thumbnail_for or _thumbnail,
        ),
        "sampleOffset": sample_offset,
        "sampleLimit": sample_limit,
        "sampleTotal": total_images,
        "sources": _preview_sources(scan),
        "orphanImages": scan.orphan_images,
        "warnings": list(scan.warnings),
        "blockers": blockers,
        # classifier：`blockers` 里只有 `hardBlockers` 会让 ready=false，其余是软提示（仍可训练）
        "hardBlockers": hard_blockers,
        "ready": (not hard_blockers if method == "classifier" else not blockers) and total_images > 0 and total_boxes > 0,
        "groups": training_split.group_summary(_split_units(groups)),
    }


# --------------------------------------------------------------------------- #
# 导出
# --------------------------------------------------------------------------- #


def _validate_target(target_dir: str) -> str:
    raw = (target_dir or "").strip()
    if not raw:
        raise ValueError("缺少导出目录")
    target = os.path.abspath(os.path.expanduser(raw))
    if os.path.exists(target):
        if not os.path.isdir(target):
            raise ValueError(f"导出目录不是文件夹: {target}")
        if os.listdir(target):
            raise ValueError(f"导出目录必须不存在或为空目录: {target}")
    return target


def _split_frames(
    groups: list[tuple[str, list[_Example]]],
    labels: list[str],
    *,
    val_ratio: float,
) -> dict[str, str]:
    """Exact image-count split with deterministic, best-effort multilabel stratification.

    Round the global validation count (Python's round), clamping to 1..N-1 for
    N >= 2. Greedily fill the smaller partition, then repair coverage with
    count-preserving swaps. Coverage is not guaranteed: sparse/co-occurring
    labels and the requested partition sizes can make it impossible.
    """
    keys = sorted(key for key, _ in groups)
    if len(keys) < 2:
        return {key: "train" for key in keys}
    val_count = max(1, min(len(keys) - 1, round(len(keys) * val_ratio)))
    labels_of = {key: {example.label for example in examples} for key, examples in groups}
    totals = {label: sum(label in labels_of[key] for key in keys) for label in sorted(labels)}
    targets = {
        label: max(1, min(total - 1, round(total * val_ratio))) if total >= 2 else 0 for label, total in totals.items()
    }
    counts = {label: 0 for label in labels}
    # Selecting the smaller side bounds the greedy work for edge ratios.
    select_val = val_count <= len(keys) - val_count
    selected: set[str] = set()
    size = val_count if select_val else len(keys) - val_count

    def score(changes: dict[str, int]) -> tuple[int, int, float]:
        missing_train = missing_val = 0
        deviation = 0.0
        for label, total in totals.items():
            count = counts[label] + changes.get(label, 0)
            val = count if select_val else total - count
            missing_train += int(total > 0 and val == total)
            missing_val += int(total >= 2 and val == 0)
            deviation += abs(val - targets[label]) / max(1, total)
        return missing_train + missing_val, missing_train, deviation

    for _ in range(size):
        key = min(
            (key for key in keys if key not in selected),
            key=lambda key: (score(dict.fromkeys(labels_of[key], 1)), key),
        )
        selected.add(key)
        for label in labels_of[key]:
            counts[label] += 1

    # Strictly improve coverage only, so swaps terminate and never alter size.
    while True:
        current = score({})[:2]
        if current[0] == 0:
            break
        best: tuple[tuple[int, int, float], str, str] | None = None
        for outgoing in sorted(selected):
            for incoming in keys:
                if incoming in selected or labels_of[incoming] == labels_of[outgoing]:
                    continue
                changes = {
                    label: int(label in labels_of[incoming]) - int(label in labels_of[outgoing])
                    for label in labels_of[incoming] | labels_of[outgoing]
                }
                candidate = score(changes)
                if candidate[:2] < current and (best is None or (candidate, outgoing, incoming) < best):
                    best = candidate, outgoing, incoming
        if best is None:
            break
        _, outgoing, incoming = best
        selected.remove(outgoing)
        selected.add(incoming)
        for label in labels_of[outgoing]:
            counts[label] -= 1
        for label in labels_of[incoming]:
            counts[label] += 1

    return {key: "val" if (key in selected) == select_val else "train" for key in keys}


def _write_label_lines(path: str, entries: list[tuple[int, tuple[float, float, float, float]]]) -> None:
    """一张画面的 label 文件：**每个框一行**（同图多类/同类多框都写多行）。"""
    lines: list[str] = []
    for class_id, rect in entries:
        x, y, w, h = rect
        cx = min(1.0, max(0.0, x + w / 2))
        cy = min(1.0, max(0.0, y + h / 2))
        bw = min(1.0, max(1e-6, w))
        bh = min(1.0, max(1e-6, h))
        lines.append(f"{class_id} {cx:.6f} {cy:.6f} {bw:.6f} {bh:.6f}")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + ("\n" if lines else ""))


def _write_data_yaml(path: str, target: str, labels: list[str]) -> None:
    lines = [
        f"path: {json.dumps(target, ensure_ascii=False)}",
        "train: images/train",
        "val: images/val",
        "names:",
    ]
    for index, label in enumerate(labels):
        lines.append(f"  {index}: {json.dumps(label, ensure_ascii=False)}")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


def options(root: str) -> dict[str, Any]:
    """训练范围可选项（轻量：只做扫描，不生成缩略图）：类别 + 数据来源（工作流）。"""
    scan = _scan(root)
    return {
        "classes": sorted({example.label for example in scan.examples}),
        "sources": _preview_sources(scan),
    }


def _filter_examples(
    scan: _Scan,
    classes: Sequence[str] | None,
    sources: Sequence[str] | None,
) -> None:
    """按类别/来源工作流过滤示例（训练范围可选，v3.1）；未知名字忽略并 warning。"""
    if classes is not None:
        known_classes = {example.label for example in scan.examples}
        selected_classes = set()
        for label in classes:
            label = str(label).strip()
            if not label:
                continue
            if label in known_classes:
                selected_classes.add(label)
            else:
                scan.warn(f"类别「{label}」不在当前数据里，已忽略")
        scan.examples = [example for example in scan.examples if example.label in selected_classes]
    if sources is not None:
        known_sources = {workflow.name for workflow in scan.workflows}
        selected_sources = set()
        for name in sources:
            name = str(name).strip()
            if not name:
                continue
            if name in known_sources:
                selected_sources.add(name)
            else:
                scan.warn(f"数据来源「{name}」不存在，已忽略")
        scan.examples = [example for example in scan.examples if example.workflow in selected_sources]


def _merge_examples(scan: _Scan, label: str) -> None:
    """所有示例改成同一个类别；同画面同位置（rect 取 4 位小数）的重复框只留第一个。"""
    seen: set[tuple[str, tuple[float, ...]]] = set()
    merged: list[_Example] = []
    for example in scan.examples:
        key = (example.image_identity or example.image_hash or example.template, tuple(round(v, 4) for v in example.rect))
        if key in seen:
            continue
        seen.add(key)
        merged.append(replace(example, label=label))
    scan.examples = merged


def export(
    root: str,
    target_dir: str,
    *,
    val_ratio: float = 0.2,
    jpeg_quality: int = 92,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
    merge_label: str | None = None,
    split_by: str = "frame",
    seed: int = 1234,
) -> dict[str, Any]:
    """导出 YOLO 数据集；类别以独立标注的 label 为准，不读取识别器参考。

    `classes` / `sources`（v3.1）只训练选中的类别/工作流（默认全部）；`target_dir` 必须不存在或
    为空目录；返回导出统计（images/train/val/classes/warnings）。

    `merge_label`（定位器）：筛选之后把所有类别合并成这一个类，同一画面里重叠重复的框只留一行；
    `split_by="group"`：按来源组整组切分（见 `training_split`），默认按画面（`_split_frames`）。
    """
    if split_by not in ("frame", "group"):
        raise ValueError("split_by 只能是 frame / group")
    if (
        isinstance(val_ratio, bool)
        or not isinstance(val_ratio, (int, float))
        or not 0 < val_ratio < 1
        or not math.isfinite(val_ratio)
    ):
        raise ValueError("val_ratio 必须在 (0, 1) 之间（默认 0.2）")
    if not 1 <= jpeg_quality <= 100:
        raise ValueError("jpeg_quality 必须在 1..100 之间")
    target = _validate_target(target_dir)

    scan = _scan(root)
    if not scan.examples:
        raise ValueError("没有可导出的 YOLO 训练数据（请先保存训练标注）")
    _filter_examples(scan, classes, sources)
    if not scan.examples:
        raise ValueError("筛选后没有可导出的训练数据（检查类别/数据来源选择）")
    merged_from = sorted({example.label for example in scan.examples}) if merge_label else []
    if merge_label:
        _merge_examples(scan, merge_label)

    labels = sorted({example.label for example in scan.examples})
    class_index = {label: index for index, label in enumerate(labels)}
    groups = _ordered_image_groups(scan)
    split_info: dict[str, Any] | None = None
    if split_by == "group":
        result = training_split.split_by_group(_split_units(groups), val_ratio, seed=seed)
        split_by_image = result.assignment
        split_info = result.summary()
        for warning in result.warnings:
            scan.warn(warning)
    else:
        split_by_image = _split_frames(groups, labels, val_ratio=val_ratio)

    images_train = os.path.join(target, "images", "train")
    images_val = os.path.join(target, "images", "val")
    labels_train = os.path.join(target, "labels", "train")
    labels_val = os.path.join(target, "labels", "val")
    for directory in (images_train, images_val, labels_train, labels_val):
        os.makedirs(directory, exist_ok=True)

    warnings = list(scan.warnings)
    class_export: dict[str, dict[str, Any]] = {
        label: {"label": label, "images": 0, "train": 0, "val": 0} for label in labels
    }
    frames = 0
    boxes_exported = 0
    train_count = 0
    val_count = 0
    multi_frames = 0
    multi_boxes = 0
    image_options = [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)]
    for image_hash, examples in groups:
        split = split_by_image.get(image_hash, "train")
        image = read_image_file(examples[0].template, cv2.IMREAD_COLOR)
        if image is None:
            warnings.append(
                f"示例图片读取失败，已跳过（{len(examples)} 个框）：{_display(scan.root, examples[0].template)}"
            )
            continue
        frames += 1
        stem = f"img_{frames:04d}"
        image_dir = images_train if split == "train" else images_val
        label_dir = labels_train if split == "train" else labels_val
        image_path = os.path.join(image_dir, stem + ".jpg")
        label_path = os.path.join(label_dir, stem + ".txt")
        if not _write_export_image(image_path, image, image_options):
            frames -= 1
            warnings.append(f"示例图片写入失败，已跳过：{_display(scan.root, examples[0].template)}")
            continue
        _write_label_lines(label_path, [(class_index[example.label], example.rect) for example in examples])
        boxes_exported += len(examples)
        if len(examples) > 1:
            multi_frames += 1
            multi_boxes += len(examples)
        for label in sorted({example.label for example in examples}):
            stats = class_export[label]
            stats["images"] += 1
            stats[split] += 1
        if split == "train":
            train_count += 1
        else:
            val_count += 1

    if val_count == 0:
        warnings.append("验证集为空：至少需要 2 张不同画面才能划分独立训练集和验证集，请补充标注图片")
    if train_count == 0:
        warnings.append("训练集为空：请检查标注图片是否可读取并补充不同画面")
    for label, stats in class_export.items():
        if stats["images"] and (not stats["train"] or not stats["val"]):
            warnings.append(f"类别「{label}」未同时覆盖训练集和验证集（画面稀少、类别共现或切分比例限制）")

    _write_data_yaml(os.path.join(target, "data.yaml"), target, labels)
    meta = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "root": scan.root,
        "workflows": [
            {"name": workflow.name, "path": workflow.path} for workflow in scan.workflows if workflow.examples > 0
        ],
        "classes": [{"id": class_index[label], **class_export[label]} for label in labels],
        **({"mergedFrom": merged_from} if merge_label else {}),
        # frames/images 同值：一张画面一张训练图；boxes 是 label 行总数
        "frames": frames,
        "images": frames,
        "boxes": boxes_exported,
        "multiBoxFrames": multi_frames,
        "multiBoxes": multi_boxes,
        "train": train_count,
        "val": val_count,
        "valFallback": False,
        "warnings": warnings,
    }
    with open(os.path.join(target, "meta.json"), "w", encoding="utf-8") as handle:
        json.dump(meta, handle, ensure_ascii=False, indent=2)

    return {
        "dir": target,
        "classes": [class_export[label] for label in labels],
        "images": frames,
        "boxes": boxes_exported,
        "train": train_count,
        "val": val_count,
        "warnings": warnings,
        **({"split": split_info} if split_info is not None else {}),
        **({"mergedFrom": merged_from} if merge_label else {}),
    }
