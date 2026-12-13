from __future__ import annotations

import pytest

from gamepilot.core.extensions.template_matching import matching_options, suppress

OPTIONS = {"confidence": 0.85, "dedupIou": 0.3}


def test_only_confidence_and_deduplication_options_remain():
    assert matching_options(OPTIONS) == (0.85, 0.3)
    assert matching_options({**OPTIONS, "scaleMin": 0.1, "scaleMax": 2, "scaleStep": 0.001}) == (0.85, 0.3)


@pytest.mark.parametrize(
    "changes",
    [
        {"confidence": True},
        {"confidence": 0.49},
        {"scaleStep": "bad"},
        {"scaleMin": True},
        {"dedupIou": 0.99},
        {"scaleMax": float("inf")},
        {"confidence": float("nan")},
    ],
)
def test_invalid_or_excessive_matching_options(changes):
    with pytest.raises(ValueError):
        matching_options({**OPTIONS, **changes})


def test_partial_options_are_rejected():
    with pytest.raises(ValueError):
        matching_options({"confidence": 0.8})


def detection(x, y, width, height, label="Q", score=0.95):
    return {
        "regionId": "bottom",
        "label": label,
        "confidence": score,
        "templateId": label,
        "_dedupIou": 0.3,
        "box": {"x": x, "y": y, "width": width, "height": height},
    }


def test_nested_scale_duplicates_collapse_but_three_adjacent_cards_remain():
    candidates = []
    for index, label in enumerate(("3", "Q", "K")):
        cx = 30 + index * 50
        candidates.extend(
            [
                detection(cx - 5, 25, 10, 20, label, 0.99),
                detection(cx - 15, 5, 30, 60, label, 0.95),
                detection(cx - 10, 15, 20, 40, label, 0.96),
            ]
        )
    result = suppress(candidates)
    assert [d["label"] for d in result["detections"]] == ["3", "Q", "K"]
    assert len(result["detections"]) == 3 and result["ambiguous"] == 0
    assert all("_dedupIou" not in d for d in result["detections"])


def test_overlapping_padded_different_rank_boxes_do_not_merge_adjacent_digits():
    items = [detection(0, 0, 54, 73, "6", 0.99), detection(28, 10, 35, 48, "5", 0.99)]
    for item in items:
        item["regionId"] = "hand"
    result = suppress(items)
    assert len(result["detections"]) == 2 and result["ambiguous"] == 0


def test_pixel_exact_five_wins_over_nearly_equal_nonexact_six():
    five = {**detection(10, 10, 20, 30, "5", 0.999999), "_exact": True}
    six = detection(10, 10, 20, 30, "6", 1)
    result = suppress([six, five])
    assert [d["label"] for d in result["detections"]] == ["5"]
    assert result["ambiguous"] == 0


def test_different_ranks_with_identical_exact_pixels_stay_ambiguous():
    five = {**detection(10, 10, 20, 30, "5", 1), "_exact": True}
    six = {**detection(10, 10, 20, 30, "6", 0.999999), "_exact": True}
    assert suppress([five, six]) == {"detections": [], "ambiguous": 1}


def test_adjacent_identical_ranks_are_not_transitively_merged():
    result = suppress([detection(0, 0, 20, 30), detection(21, 0, 20, 30), detection(-1, -1, 22, 32, score=0.9)])
    assert len(result["detections"]) == 2


def test_bottom_same_column_shifted_duplicate_keeps_best_anchor():
    result = suppress([detection(10, 0, 20, 30, "2", 0.99), detection(10, 17, 20, 30, "2", 0.82)])
    assert len(result["detections"]) == 1
    assert result["detections"][0]["box"]["y"] == 0


def test_bottom_three_cards_with_offset_duplicate_are_three_not_four():
    result = suppress(
        [
            detection(10, 0, 20, 30, "2", 0.99),
            detection(10, 17, 20, 30, "2", 0.82),
            detection(40, 0, 20, 30, "9", 0.98),
            detection(70, 0, 20, 30, "8", 0.97),
        ]
    )
    assert [d["label"] for d in result["detections"]] == ["2", "9", "8"]
    assert result["ambiguous"] == 0


def test_bottom_shifted_different_rank_is_ambiguous_not_forced():
    assert suppress([detection(10, 0, 20, 30, "2", 0.99), detection(10, 17, 20, 30, "3", 0.97)]) == {
        "detections": [],
        "ambiguous": 1,
    }


def test_bottom_horizontal_same_ranks_remain_separate():
    assert len(suppress([detection(10, 0, 20, 30, "2"), detection(34, 0, 20, 30, "2")])["detections"]) == 2


@pytest.mark.parametrize("region", ["hand", "self", "up", "down"])
def test_bottom_column_rule_does_not_change_other_regions(region):
    items = [detection(10, 0, 20, 30, "2", 0.99), detection(10, 17, 20, 30, "2", 0.82)]
    for item in items:
        item["regionId"] = region
    assert len(suppress(items)["detections"]) == 2


def test_bottom_disjoint_vertical_and_wide_covering_windows_remain_separate():
    assert len(suppress([detection(10, 0, 20, 30, "2"), detection(10, 31, 20, 30, "2")])["detections"]) == 2
    assert len(suppress([detection(10, 0, 20, 30, "2"), detection(0, 17, 60, 30, "2")])["detections"]) == 2


def test_competing_rank_at_same_position_is_ambiguous_even_different_size():
    result = suppress([detection(10, 10, 10, 20, "Q", 0.99), detection(0, -10, 30, 60, "K", 0.97)])
    assert result == {"detections": [], "ambiguous": 1}
