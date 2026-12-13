"""训练数据体检 + YOLO 数据集导出（M0「训练数据」工具，引擎侧）。

扫描工作区（用户选的文件夹）下所有工作流的 `graph.json`，聚合 `yolo` 识别器的示例框：

- `preview(root)`：体检 —— **类别以示例框 label 为准**（有意义的非自动名直接作为类别，同一画面可多类多框；
  空 label 或 `ai_N` 自动名才归一为识别器名并在 notes/warnings 记录），
  统计每类图片/框数/覆盖工作流数、报告缺图/坏 JSON/自动名/孤儿图片，并给出「每类 ≥20 张」blockers；
- `export(root, target_dir)`：导出标准 YOLO 数据集（`images/{train,val}` + `labels/{train,val}`
  + `data.yaml` + `meta.json`），类别 id 按 label 排序稳定，训练/验证按**画面**分层切分。

数据形状（桌面端写入，本模块只读）：`templates/<label>_aiN.png` 是**整帧截图**（不是裁剪图），
`graph.json` 的 `recognizers[<id>].examples[]` 每项是 `{template, rect: [x, y, w, h], label}`，
`rect` 为整帧归一化坐标。类别以**示例 label** 为准（多类标注：同一画面/同一识别器可落多个类别）；
只有空 label 或 `ai_N` 自动名（历史脏数据）才归一为识别器名（`spec.label`，缺省用识别器 key）。

体检/导出都**不抛数据层错误**：坏 JSON、缺图片、坏 rect 一律记 warning 并跳过，让工具能先
体检再修数据；只有调用参数错误（导出目录非空、val_ratio 越界、没有可导出数据）才抛 ValueError。
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import shutil
import time
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any

import cv2

#: 工作流目录里的图文件名（`library.GRAPH_FILE` 的同一口径；这里不 import library，保持 core 纯净）
GRAPH_FILE = "graph.json"
#: 工作流里的模板/训练图目录
TEMPLATES_DIR = "templates"
#: 每类建议的最少样本数（少于这个数报 blocker）
MIN_IMAGES_PER_CLASS = 20
#: 预览缩略图上限/长边/JPEG 质量（生成要快：最多 12 张，长边 480）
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


@dataclass
class _Scan:
    root: str = ""
    workflows: list[_Workflow] = field(default_factory=list)
    examples: list[_Example] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    orphan_images: int = 0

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


# --------------------------------------------------------------------------- #
# 扫描
# --------------------------------------------------------------------------- #


def _iter_graph_files(root: str) -> Iterator[str]:
    """递归找 `graph.json`（跳过隐藏目录，顺序稳定：目录/文件都按名字排序）。"""
    for current, dirs, files in os.walk(root):
        dirs[:] = sorted(item for item in dirs if not item.startswith("."))
        if GRAPH_FILE in files:
            yield os.path.join(current, GRAPH_FILE)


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


def _parse_rect(raw: object) -> tuple[float, float, float, float] | None:
    """归一化 [x, y, w, h]：4 个数字、w/h > 0，坐标允许轻微越界（导出时再钳）。"""
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    values: list[float] = []
    for item in raw:
        if isinstance(item, bool) or not isinstance(item, (int, float)):
            return None
        values.append(float(item))
    x, y, w, h = values
    if w <= 0 or h <= 0:
        return None
    return (x, y, w, h)


def _recognizer_label(spec: dict[str, Any], key: str) -> str:
    return str(spec.get("label") or "").strip() or key


def _resolve_template(workflow_dir: str, template: str) -> str:
    raw = template.strip().replace("\\", os.sep).replace("/", os.sep)
    if os.path.isabs(raw):
        return os.path.abspath(raw)
    return os.path.abspath(os.path.join(workflow_dir, raw))


def _referenced_templates(data: dict[str, Any]) -> set[str]:
    """一个工作流里被任何识别器引用过的模板文件名（用于孤儿图片统计）。"""
    referenced: set[str] = set()
    recognizers = data.get("recognizers")
    if not isinstance(recognizers, dict):
        return referenced
    for spec in recognizers.values():
        if not isinstance(spec, dict):
            continue
        template = spec.get("template")
        if isinstance(template, str) and template.strip():
            referenced.add(os.path.basename(template.strip().replace("\\", "/")))
        examples = spec.get("examples")
        if not isinstance(examples, list):
            continue
        for example in examples:
            if not isinstance(example, dict):
                continue
            example_template = example.get("template")
            if isinstance(example_template, str) and example_template.strip():
                referenced.add(os.path.basename(example_template.strip().replace("\\", "/")))
    return referenced


def _orphan_images(workflow_dir: str, data: dict[str, Any]) -> int:
    """templates 目录里没被任何示例/模板引用的 `*_ai*.png` 数量（仅报告）。"""
    templates_dir = os.path.join(workflow_dir, TEMPLATES_DIR)
    if not os.path.isdir(templates_dir):
        return 0
    referenced = _referenced_templates(data)
    count = 0
    for filename in os.listdir(templates_dir):
        if not filename.lower().endswith(".png") or "_ai" not in filename:
            continue
        if os.path.isfile(os.path.join(templates_dir, filename)) and filename not in referenced:
            count += 1
    return count


def _scan(root: str) -> _Scan:
    raw_root = (root or "").strip()
    scan = _Scan(root=os.path.abspath(os.path.expanduser(raw_root)) if raw_root else "")
    if not scan.root or not os.path.isdir(scan.root):
        scan.warn(f"工作区目录不存在：{raw_root or '（空）'}")
        return scan

    graph_files = list(_iter_graph_files(scan.root))
    if not graph_files:
        scan.warn("工作区里没有找到任何 graph.json（先新建或导入工作流）")
        return scan

    hash_cache: dict[str, str | None] = {}
    for graph_path in graph_files:
        workflow_dir = os.path.dirname(graph_path)
        name = _workflow_name(scan.root, workflow_dir)
        data: dict[str, Any] | None = None
        try:
            with open(graph_path, encoding="utf-8") as handle:
                loaded = json.load(handle)
            if isinstance(loaded, dict):
                data = loaded
            else:
                scan.warn(f"跳过无法解析的 {_display(scan.root, graph_path)}：顶层不是对象")
        except (OSError, ValueError) as error:
            scan.warn(f"跳过无法解析的 {_display(scan.root, graph_path)}：{error}")
        if data is None:
            scan.workflows.append(_Workflow(name=name, path=workflow_dir))
            continue

        yolo_recognizers = 0
        example_count = 0
        recognizers = data.get("recognizers")
        if not isinstance(recognizers, dict):
            recognizers = {}
        for key in sorted(recognizers, key=str):
            spec = recognizers[key]
            if not isinstance(spec, dict):
                continue
            if str(spec.get("type") or "").strip().lower() != "yolo":
                continue
            yolo_recognizers += 1
            recognizer_label = _recognizer_label(spec, str(key))
            if _AUTO_LABEL.match(recognizer_label):
                scan.warn(f"识别器「{recognizer_label}」（{name}）是自动名，建议改成有意义的类别名")
            examples = spec.get("examples")
            if not isinstance(examples, list) or not examples:
                scan.warn(f"识别器「{recognizer_label}」（{name}）没有示例框，无法用于训练")
                continue
            for index, raw_example in enumerate(examples, start=1):
                if not isinstance(raw_example, dict):
                    scan.warn(f"识别器「{recognizer_label}」（{name}）的第 {index} 个示例格式不对，已跳过")
                    continue
                rect = _parse_rect(raw_example.get("rect"))
                if rect is None:
                    scan.warn(f"识别器「{recognizer_label}」（{name}）的第 {index} 个示例框不合法，已跳过")
                    continue
                template = str(raw_example.get("template") or "").strip()
                if not template:
                    scan.warn(f"识别器「{recognizer_label}」（{name}）的第 {index} 个示例没有图片，已跳过")
                    continue
                template_path = _resolve_template(workflow_dir, template)
                if not os.path.isfile(template_path):
                    scan.warn(f"示例图片缺失：{_display(scan.root, template_path)}（识别器「{recognizer_label}」）")
                if template_path not in hash_cache:
                    hash_cache[template_path] = _file_sha1(template_path) if os.path.isfile(template_path) else None
                image_hash = hash_cache[template_path]
                example_label = str(raw_example.get("label") or "").strip()
                note: str | None = None
                if example_label and not _AUTO_LABEL.match(example_label):
                    # 多类标注：示例框 label 就是类别（同一识别器/同一画面可以落多个类，不归一）
                    category = example_label
                    if category != recognizer_label:
                        note = f"示例类别「{category}」（多类标注）"
                else:
                    # 空 label / ai_N 自动名（历史脏数据）→ 归一为识别器名
                    category = recognizer_label
                    if example_label and example_label != recognizer_label:
                        note = f"示例 label「{example_label}」已归一为「{recognizer_label}」"
                        scan.warn(
                            f"识别器「{recognizer_label}」（{name}）的示例 label「{example_label}」"
                            "与识别器名不一致，已按识别器名归一"
                        )
                scan.examples.append(
                    _Example(
                        label=category,
                        workflow=name,
                        workflow_path=workflow_dir,
                        template=template_path,
                        rect=rect,
                        note=note,
                        image_hash=image_hash,
                    )
                )
                example_count += 1
        scan.workflows.append(
            _Workflow(
                name=name,
                path=workflow_dir,
                yolo_recognizers=yolo_recognizers,
                examples=example_count,
            )
        )
        scan.orphan_images += _orphan_images(workflow_dir, data)

    scan.workflows.sort(key=lambda item: item.name)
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
            item.images.add(example.image_hash)
        item.workflows.add(example.workflow)
        if example.note:
            item.note(example.note)
        if example.label in auto_labels:
            item.note("自动名建议改成有意义的类别名")
    return stats


def _ordered_image_groups(scan: _Scan) -> list[tuple[str, list[_Example]]]:
    """按源图内容 hash 把标注框聚成「一张画面多个框」；顺序稳定（类别集合 + 代表路径）。

    图片缺失/读不出的示例没有 hash，不能作为训练画面（框数仍计入 totalBoxes 并已有 warning）。
    """
    groups: dict[str, list[_Example]] = {}
    for example in sorted(scan.examples, key=lambda item: (item.label, item.workflow, item.template)):
        if example.image_hash:
            groups.setdefault(example.image_hash, []).append(example)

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


def _thumbnail(
    path: str, *, max_side: int = SAMPLE_MAX_SIDE, quality: int = SAMPLE_JPEG_QUALITY
) -> _SampleImage | None:
    """源 PNG → 长边 ≤480 的 JPEG dataURL（顺带返回原图宽高，rect 是相对原图的归一化坐标）。"""
    image = cv2.imread(path, cv2.IMREAD_COLOR)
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
    limit: int = SAMPLE_LIMIT,
) -> list[dict[str, Any]]:
    """训练集缩略图（按画面去重）：先每类取 1 张，再按类轮转补满；每张带 `boxes` 框数。"""
    by_label: dict[str, list[tuple[str, list[_Example]]]] = {}
    for group in groups:
        for label in sorted({example.label for example in group[1]}):
            by_label.setdefault(label, []).append(group)

    chosen: list[dict[str, Any]] = []
    used: set[str] = set()

    def add(key: str, examples: list[_Example]) -> bool:
        if len(chosen) >= limit or key in used:
            return False
        primary = examples[0]
        thumbnail = _thumbnail(primary.template)
        if thumbnail is None:
            return False
        used.add(key)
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
        return True

    # 1) 每类先取 1 张（按 label 排序；同类里按 画面顺序稳定）
    for label in sorted(by_label):
        for key, examples in by_label[label]:
            if add(key, examples):
                break
            if len(chosen) >= limit:
                return chosen

    # 2) 不足 12 再按类轮转补满
    pointers = {label: 1 for label in by_label}
    while len(chosen) < limit:
        progressed = False
        for label in sorted(by_label):
            candidates = by_label[label]
            while pointers[label] < len(candidates):
                key, examples = candidates[pointers[label]]
                pointers[label] += 1
                if add(key, examples):
                    progressed = True
                    break
            if len(chosen) >= limit:
                break
        if not progressed:
            break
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


def preview(root: str) -> dict[str, Any]:
    """训练数据体检：返回画面/框统计 / warnings / blockers / ready（不抛数据层错误）。

    「画面」= 源图内容相同的一组标注框（跨识别器也合并）：一张截图框了 3 个目标只算 1 张图、
    3 个框；`totalImages` 是画面数，`totalBoxes` 是框数。
    """
    scan = _scan(root)
    groups = _ordered_image_groups(scan)
    stats = _class_stats(scan)

    classes: list[dict[str, Any]] = []
    for label in sorted(stats):
        item = stats[label]
        classes.append(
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
    if total_boxes == 0:
        blockers.append("没有找到 YOLO 训练示例（先给识别器框选示例框）")
    elif total_images == 0:
        blockers.append("示例图片都缺失/读不出，无法用于训练（先补回 templates 里的参考图）")
    for label in sorted(stats):
        image_count = len(stats[label].images)
        if image_count < MIN_IMAGES_PER_CLASS:
            blockers.append(f"类别「{label}」只有 {image_count} 张画面（建议 ≥20）")

    if any(len(examples) > 1 for _, examples in groups):
        scan.warn(f"同一画面有多个框：共 {total_images} 张图 / {total_boxes} 个框（按一张图多框处理）")
    if scan.orphan_images:
        scan.warn(f"有 {scan.orphan_images} 张 *_ai*.png 没有被任何示例引用（仅提示，可清理）")

    return {
        "root": scan.root,
        "classes": classes,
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
        "samples": _preview_samples(scan, groups),
        "sources": _preview_sources(scan),
        "orphanImages": scan.orphan_images,
        "warnings": list(scan.warnings),
        "blockers": blockers,
        "ready": not blockers and total_images > 0,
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
    """按**画面**做分层切分：每类 ≥2 张画面时取每 5 张的第 1 张进 val，单张类全 train。

    多类同图时按先出现的类分配，再兜底保证「每类都至少 1 张 val」（不会把同一张图拆到两边）。
    """
    stride = max(2, round(1.0 / val_ratio))
    keys = [key for key, _ in groups]
    labels_of = {key: {example.label for example in examples} for key, examples in groups}
    split: dict[str, str] = {}
    for label in labels:
        members = [key for key in keys if label in labels_of[key]]
        if len(members) < 2:
            continue
        for index, key in enumerate(members):
            if key in split:
                continue
            split[key] = "val" if index % stride == 0 else "train"
    for key in keys:
        split.setdefault(key, "train")
    for label in labels:
        members = [key for key in keys if label in labels_of[key]]
        if len(members) >= 2 and not any(split[key] == "val" for key in members):
            split[members[0]] = "val"
    return split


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


def export(
    root: str,
    target_dir: str,
    *,
    val_ratio: float = 0.2,
    jpeg_quality: int = 92,
    classes: Sequence[str] | None = None,
    sources: Sequence[str] | None = None,
) -> dict[str, Any]:
    """导出 YOLO 数据集；类别用识别器名（脏 label 已归一）。

    `classes` / `sources`（v3.1）只训练选中的类别/工作流（默认全部）；`target_dir` 必须不存在或
    为空目录；返回导出统计（images/train/val/classes/warnings）。
    """
    if not 0 < val_ratio < 1:
        raise ValueError("val_ratio 必须在 (0, 1) 之间（默认 0.2）")
    if not 1 <= jpeg_quality <= 100:
        raise ValueError("jpeg_quality 必须在 1..100 之间")
    target = _validate_target(target_dir)

    scan = _scan(root)
    if not scan.examples:
        raise ValueError("没有可导出的 YOLO 训练数据（先给 yolo 识别器框选示例）")
    _filter_examples(scan, classes, sources)
    if not scan.examples:
        raise ValueError("筛选后没有可导出的训练数据（检查类别/数据来源选择）")

    labels = sorted({example.label for example in scan.examples})
    class_index = {label: index for index, label in enumerate(labels)}
    groups = _ordered_image_groups(scan)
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
    written: list[tuple[str, str, list[str]]] = []
    image_options = [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)]
    for image_hash, examples in groups:
        split = split_by_image.get(image_hash, "train")
        image = cv2.imread(examples[0].template, cv2.IMREAD_COLOR)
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
        if not cv2.imwrite(image_path, image, image_options):
            frames -= 1
            warnings.append(f"示例图片写入失败，已跳过：{_display(scan.root, examples[0].template)}")
            continue
        _write_label_lines(label_path, [(class_index[example.label], example.rect) for example in examples])
        written.append((image_path, label_path, [example.label for example in examples]))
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

    # 兜底：所选数据太少（每类只有 1 张画面）时分层切分切不出 val，ultralytics 会
    # 直接报 "val: Error loading data"。把一张训练图同时放进 val，保证训练能跑。
    val_fallback = False
    if val_count == 0 and written:
        image_path, label_path, frame_labels = written[-1]
        stem = os.path.splitext(os.path.basename(image_path))[0]
        shutil.copy2(image_path, os.path.join(images_val, stem + ".jpg"))
        shutil.copy2(label_path, os.path.join(labels_val, stem + ".txt"))
        for label in sorted(set(frame_labels)):
            class_export[label]["val"] += 1
        val_count = 1
        val_fallback = True
        warnings.append(
            "验证集为空（所选数据太少或每类只有 1 张画面），已把 1 张训练图同时用作验证集；训练指标仅供参考"
        )

    _write_data_yaml(os.path.join(target, "data.yaml"), target, labels)
    meta = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "root": scan.root,
        "workflows": [
            {"name": workflow.name, "path": workflow.path}
            for workflow in scan.workflows
            if workflow.yolo_recognizers > 0
        ],
        "classes": [{"id": class_index[label], **class_export[label]} for label in labels],
        # frames/images 同值：一张画面一张训练图；boxes 是 label 行总数
        "frames": frames,
        "images": frames,
        "boxes": boxes_exported,
        "multiBoxFrames": multi_frames,
        "multiBoxes": multi_boxes,
        "train": train_count,
        "val": val_count,
        "valFallback": val_fallback,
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
    }
