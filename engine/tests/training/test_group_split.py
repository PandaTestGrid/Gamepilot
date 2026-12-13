"""按来源组切分（`training_split`，纯函数）。"""

from __future__ import annotations

import pytest

from gamepilot.core.training import training_split
from gamepilot.core.training.training_split import Unit, split_by_group


def _units(spec: dict[str, list[dict[str, int]]], *, indexes: bool = False) -> list[Unit]:
    """`{组: [每张画面的 {类别: 框数}]}` → Unit 列表。"""
    units: list[Unit] = []
    for group, frames in spec.items():
        for number, labels in enumerate(frames):
            units.append(Unit(f"{group}#{number}", group, labels, number if indexes else None))
    return units


def _val_groups(result: training_split.SplitResult, units: list[Unit]) -> set[str]:
    return {unit.group for unit in units if result.assignment[unit.key] == "val"}


def test_three_groups_whole_group_goes_to_val() -> None:
    labels = {"a": 10, "b": 10}
    units = _units(
        {
            "rec:big": [labels] * 8,
            "rec:mid": [labels] * 2,
            "rec:small": [labels] * 1,
        }
    )
    result = split_by_group(units, 0.2)
    val_groups = _val_groups(result, units)
    # 整组进 val 或整组进 train：一个组的画面不会被拆开
    for group in ("rec:big", "rec:mid", "rec:small"):
        sides = {result.assignment[unit.key] for unit in units if unit.group == group}
        assert len(sides) == 1
    assert val_groups == {"rec:mid"}  # 占比 2/11 最接近 0.2
    assert result.val_groups == ["rec:mid"]
    assert result.train_groups == ["rec:big", "rec:small"]
    assert result.fallback is None and result.warnings == []
    assert result.summary() == {
        "by": "group",
        "trainGroups": ["rec:big", "rec:small"],
        "valGroups": ["rec:mid"],
        "fallback": None,
    }


def test_split_is_deterministic_and_order_independent() -> None:
    labels = {"a": 5, "b": 5}
    units = _units({"rec:1": [labels] * 5, "rec:2": [labels] * 3, "rec:3": [labels] * 4})
    first = split_by_group(units, 0.3)
    assert split_by_group(units, 0.3).assignment == first.assignment
    assert split_by_group(list(reversed(units)), 0.3).assignment == first.assignment


def test_ratio_is_approximated_by_box_share() -> None:
    labels = {"a": 20, "b": 20}
    units = _units({f"rec:{index}": [labels] for index in range(10)})
    result = split_by_group(units, 0.3)
    assert len(result.val_groups) == 3


def test_missing_classes_dominate_the_cost() -> None:
    # rec:x 缺 b：放进 val 会让 val 缺 b → 代价大；应选择 rec:y 做 val
    units = _units(
        {
            "rec:x": [{"a": 30}],
            "rec:y": [{"a": 10, "b": 10}],
            "rec:z": [{"a": 30, "b": 30}],
        }
    )
    result = split_by_group(units, 0.2)
    assert result.val_groups == ["rec:y"]


def test_class_only_in_one_group_stays_in_train() -> None:
    units = _units({"rec:1": [{"a": 8, "rare": 4}], "rec:2": [{"a": 8}], "rec:3": [{"a": 8}]})
    result = split_by_group(units, 0.34)
    assert "rec:1" not in result.val_groups  # 否则 train 里没有 rare


def test_many_groups_use_greedy_and_stay_valid() -> None:
    labels = {"a": 5, "b": 5, "c": 5}
    units = _units({f"rec:{index:02d}": [labels] for index in range(20)})
    result = split_by_group(units, 0.25)
    assert result.fallback is None
    assert 3 <= len(result.val_groups) <= 7
    assert set(result.train_groups) | set(result.val_groups) == {f"rec:{index:02d}" for index in range(20)}
    assert set(result.train_groups).isdisjoint(result.val_groups)
    again = split_by_group(units, 0.25)
    assert again.val_groups == result.val_groups


def test_greedy_covers_classes_in_val() -> None:
    # 20 组，每组只含一个类别（5 类轮转）；val 应覆盖到每个类别
    units = [Unit(f"u{index}", f"rec:{index:02d}", {f"c{index % 5}": 6}) for index in range(20)]
    result = split_by_group(units, 0.25)
    val_classes = {label for unit in units if result.assignment[unit.key] == "val" for label in unit.labels}
    assert val_classes == {f"c{index}" for index in range(5)}


def test_single_group_falls_back_to_time_block() -> None:
    units = _units({"rec:only": [{"a": 2}] * 10}, indexes=True)
    # 打乱输入顺序：块切分按 frame_index 而不是输入顺序
    result = split_by_group(list(reversed(units)), 0.2)
    assert result.fallback == "frame-block"
    val_keys = sorted(key for key, side in result.assignment.items() if side == "val")
    assert val_keys == sorted(["rec:only#8", "rec:only#9"])
    assert result.train_groups == result.val_groups == ["rec:only"]
    assert any("同一来源" in warning for warning in result.warnings)


def test_single_group_without_frame_index_is_frame_random_and_seeded() -> None:
    units = _units({"rec:only": [{"a": 2, "b": 2}] * 10})
    one = split_by_group(units, 0.3, seed=1)
    assert one.fallback == "frame-random"
    assert sum(side == "val" for side in one.assignment.values()) == 3
    assert split_by_group(units, 0.3, seed=1).assignment == one.assignment
    assert any("同一来源" in warning for warning in one.warnings)


def test_each_image_its_own_group_is_image_fallback() -> None:
    units = [Unit(f"u{index}", f"img:{index}", {"a": 10, "b": 10}) for index in range(10)]
    result = split_by_group(units, 0.2)
    assert result.fallback == "image"
    assert sum(side == "val" for side in result.assignment.values()) == 2
    assert result.train_groups == [] and result.val_groups == []
    assert any("没有来源录像" in warning for warning in result.warnings)


def test_tiny_inputs() -> None:
    assert split_by_group([], 0.2).assignment == {}
    single = split_by_group([Unit("x", "rec:1", {"a": 1})], 0.2)
    assert single.assignment == {"x": "train"} and single.warnings


def test_validates_inputs() -> None:
    units = _units({"rec:1": [{"a": 1}], "rec:2": [{"a": 1}]})
    for bad in (0, 1, -0.1, 1.5, float("nan")):
        with pytest.raises(ValueError, match="valRatio"):
            split_by_group(units, bad)
    with pytest.raises(ValueError, match="key"):
        split_by_group([Unit("x", "rec:1", {"a": 1}), Unit("x", "rec:2", {"a": 1})], 0.2)


def test_group_summary() -> None:
    units = _units({"rec:b": [{"a": 2}, {"a": 1, "b": 1}], "rec:a": [{"b": 5}]})
    assert training_split.group_summary(units) == [
        {"id": "rec:a", "images": 1, "boxes": 5},
        {"id": "rec:b", "images": 2, "boxes": 4},
    ]
