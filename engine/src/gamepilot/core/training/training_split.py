"""按来源组（group）切分训练 / 验证画面（yolo `splitBy:'group'` 与 classifier 共用，纯函数）。

单元（`Unit`）= 一张画面：它属于哪个来源组、每个类别有几个框、可选的帧序号。

1. **≥2 个组**：整组进 val 或整组进 train。代价
   `10×(val 缺类数) + 10×(train 缺类数) + |val 框占比 − valRatio|`，
   ≤12 组枚举全部非空真子集，更多组贪心加组 + 一轮单组交换修复；并列取字典序最小（确定性）。
2. **只有 1 个组**：退化为时间块——有 `frame_index` 的按帧序号排序，末尾 `valRatio` 的连续帧做 val
   （`fallback="frame-block"`）；没有帧序号的按种子打乱后逐帧贪心（`fallback="frame-random"`）。
3. **每张图自成一组**（没有来源录像信息，组 id 全是 `img:` 开头）：等同按画面切分
   （`fallback="image"`）。

退化路径都会给 warning「指标偏乐观」。
"""

from __future__ import annotations

import itertools
import math
import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

#: 每类在 val 里希望至少有的框数上限（`min(5, ⌊总数/2⌋)`）
MIN_VAL_SUPPORT = 5
#: 超过这个组数不再枚举子集，改贪心
ENUMERATE_LIMIT = 12
IMAGE_GROUP_PREFIX = "img:"

FALLBACK_FRAME_BLOCK = "frame-block"
FALLBACK_FRAME_RANDOM = "frame-random"
FALLBACK_IMAGE = "image"


@dataclass(frozen=True)
class Unit:
    """一张画面：`labels` 是 `{类别: 框数}`。"""

    key: str
    group: str
    labels: Mapping[str, int]
    frame_index: int | None = None


@dataclass
class SplitResult:
    assignment: dict[str, str]
    by: str = "group"
    train_groups: list[str] = field(default_factory=list)
    val_groups: list[str] = field(default_factory=list)
    fallback: str | None = None
    warnings: list[str] = field(default_factory=list)

    def summary(self) -> dict[str, object]:
        """`split` 对象（job 的 `dataset.split` 与报告共用）。"""
        return {
            "by": self.by,
            "trainGroups": list(self.train_groups),
            "valGroups": list(self.val_groups),
            "fallback": self.fallback,
        }


def group_summary(units: Sequence[Unit]) -> list[dict[str, object]]:
    """`[{id, images, boxes}]`，按 id 排序（preview 的 `groups`）。"""
    grouped: dict[str, list[int]] = {}
    for unit in units:
        entry = grouped.setdefault(unit.group, [0, 0])
        entry[0] += 1
        entry[1] += sum(unit.labels.values())
    return [{"id": key, "images": value[0], "boxes": value[1]} for key, value in sorted(grouped.items())]


# --------------------------------------------------------------------------- #
# 代价
# --------------------------------------------------------------------------- #


class _Problem:
    """一组「分配单位」（组或单帧）的类别向量 + 代价函数。`order` 决定并列时谁优先。"""

    def __init__(self, vectors: Mapping[str, Mapping[str, int]], val_ratio: float, order: Sequence[str] | None = None) -> None:
        self.ids = list(order) if order is not None else sorted(vectors)
        self.rank = {key: index for index, key in enumerate(self.ids)}
        self.vectors = vectors
        self.val_ratio = val_ratio
        self.totals: dict[str, int] = {}
        for vector in vectors.values():
            for label, count in vector.items():
                self.totals[label] = self.totals.get(label, 0) + count
        self.boxes = sum(self.totals.values())
        self.need = {label: min(MIN_VAL_SUPPORT, total // 2) for label, total in self.totals.items()}

    def _cost(self, counts: Mapping[str, int], boxes: int) -> float:
        missing = 0
        for label, total in self.totals.items():
            in_val = counts.get(label, 0)
            missing += int(in_val < self.need[label])  # val 缺类
            missing += int(total - in_val < max(1, self.need[label]))  # train 缺类
        deviation = abs(boxes / self.boxes - self.val_ratio) if self.boxes else 0.0
        return round(10 * missing + deviation, 9)

    def _state(self, keys: Sequence[str]) -> tuple[dict[str, int], int]:
        counts: dict[str, int] = {}
        boxes = 0
        for key in keys:
            for label, count in self.vectors[key].items():
                counts[label] = counts.get(label, 0) + count
                boxes += count
        return counts, boxes

    def _with(self, counts: Mapping[str, int], boxes: int, add: str | None, drop: str | None) -> tuple[dict[str, int], int]:
        merged = dict(counts)
        for key, sign in ((add, 1), (drop, -1)):
            if key is None:
                continue
            for label, count in self.vectors[key].items():
                merged[label] = merged.get(label, 0) + sign * count
                boxes += sign * count
        return merged, boxes

    def cost(self, keys: Sequence[str]) -> float:
        return self._cost(*self._state(keys))

    def best_subset(self) -> list[str]:
        """代价最小的非空真子集（确定性）。"""
        if len(self.ids) <= ENUMERATE_LIMIT:
            best: tuple[float, tuple[int, ...], tuple[str, ...]] | None = None
            for size in range(1, len(self.ids)):
                for subset in itertools.combinations(self.ids, size):
                    candidate = (self.cost(subset), tuple(sorted(self.rank[key] for key in subset)), subset)
                    if best is None or candidate < best:
                        best = candidate
            return list(best[2]) if best else []
        return self._greedy()

    def _greedy(self) -> list[str]:
        selected: list[str] = []
        remaining = list(self.ids)
        counts: dict[str, int] = {}
        boxes = 0
        current = math.inf
        while len(remaining) > 1:
            scored = min(
                (self._cost(*self._with(counts, boxes, key, None)), self.rank[key], key) for key in remaining
            )
            if selected and scored[0] >= current:
                break
            current, key = scored[0], scored[2]
            counts, boxes = self._with(counts, boxes, key, None)
            selected.append(key)
            remaining.remove(key)
        return self._repair(selected, remaining, counts, boxes, current)

    def _repair(
        self, selected: list[str], remaining: list[str], counts: dict[str, int], boxes: int, current: float
    ) -> list[str]:
        """最优单组交换（只接受严格改善，保证终止）。"""
        while selected and remaining:
            best: tuple[float, int, int, str, str] | None = None
            for outgoing in selected:
                base, base_boxes = self._with(counts, boxes, None, outgoing)
                for incoming in remaining:
                    cost = self._cost(*self._with(base, base_boxes, incoming, None))
                    candidate = (cost, self.rank[outgoing], self.rank[incoming], outgoing, incoming)
                    if cost < current and (best is None or candidate < best):
                        best = candidate
            if best is None:
                break
            current, _, _, outgoing, incoming = best
            counts, boxes = self._with(counts, boxes, incoming, outgoing)
            selected = [key for key in selected if key != outgoing] + [incoming]
            remaining = [key for key in remaining if key != incoming] + [outgoing]
        return selected

def _vectors(units: Sequence[Unit], *, by_group: bool) -> dict[str, dict[str, int]]:
    vectors: dict[str, dict[str, int]] = {}
    for unit in units:
        target = vectors.setdefault(unit.group if by_group else unit.key, {})
        for label, count in unit.labels.items():
            target[label] = target.get(label, 0) + count
    return vectors


# --------------------------------------------------------------------------- #
# 对外
# --------------------------------------------------------------------------- #


def split_by_group(units: Sequence[Unit], val_ratio: float, *, seed: int = 1234) -> SplitResult:
    """把画面切成 train / val；返回 `{key: 'train'|'val'}` 与切分说明。"""
    if not 0 < val_ratio < 1 or not math.isfinite(val_ratio):
        raise ValueError("valRatio 必须是 (0, 1) 之间的有限数值")
    keys = sorted(unit.key for unit in units)
    if len(set(keys)) != len(keys):
        raise ValueError("画面 key 不能重复")
    if len(keys) < 2:
        warning = "只有 1 张画面，无法划分验证集"
        return SplitResult({key: "train" for key in keys}, fallback=FALLBACK_IMAGE, warnings=[warning])

    group_ids = sorted({unit.group for unit in units})
    if all(group.startswith(IMAGE_GROUP_PREFIX) for group in group_ids):
        warning = "没有来源录像信息，按画面切分，验证集与训练集可能来自同一局，指标偏乐观"
        return _split_units(units, val_ratio, seed, FALLBACK_IMAGE, warning)
    if len(group_ids) >= 2:
        problem = _Problem(_vectors(units, by_group=True), val_ratio)
        val_groups = set(problem.best_subset())
        assignment = {unit.key: "val" if unit.group in val_groups else "train" for unit in units}
        return SplitResult(
            assignment,
            train_groups=[group for group in group_ids if group not in val_groups],
            val_groups=[group for group in group_ids if group in val_groups],
        )
    # 单组：时间块 / 逐帧
    return _split_single_group(units, val_ratio, seed, group_ids[0])


def _split_units(units: Sequence[Unit], val_ratio: float, seed: int, fallback: str, warning: str) -> SplitResult:
    """每个画面是一个分配单位；先按种子打乱，让并列代价的取舍可复现但不总偏向前面的画面。"""
    vectors = _vectors(units, by_group=False)
    order = sorted(vectors)
    random.Random(seed).shuffle(order)
    val = set(_Problem(vectors, val_ratio, order).best_subset())
    assignment = {unit.key: "val" if unit.key in val else "train" for unit in units}
    return SplitResult(assignment, fallback=fallback, warnings=[warning])


def _split_single_group(units: Sequence[Unit], val_ratio: float, seed: int, group: str) -> SplitResult:
    warning = "验证集与训练集来自同一来源，指标偏乐观"
    if all(unit.frame_index is not None for unit in units):
        ordered = sorted(units, key=lambda unit: (unit.frame_index or 0, unit.key))
        count = max(1, min(len(ordered) - 1, round(len(ordered) * val_ratio)))
        val = {unit.key for unit in ordered[-count:]}
        assignment = {unit.key: "val" if unit.key in val else "train" for unit in units}
        return SplitResult(
            assignment,
            train_groups=[group],
            val_groups=[group],
            fallback=FALLBACK_FRAME_BLOCK,
            warnings=[warning],
        )
    result = _split_units(units, val_ratio, seed, FALLBACK_FRAME_RANDOM, warning)
    result.train_groups, result.val_groups = [group], [group]
    return result

