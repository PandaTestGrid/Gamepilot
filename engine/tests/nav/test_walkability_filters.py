"""Binary filter contracts: topology, protected states, tile seams and limits."""
import cv2
import numpy as np
import pytest

from gamepilot.nav import walkability_filters as filters
from gamepilot.nav import walkability_ops as ops


def run(mask, config, locks=None, coverage=None):
    result = np.array(mask, dtype=np.uint8)
    locks = np.zeros(result.shape, bool) if locks is None else locks.copy()
    coverage = np.ones(result.shape, bool) if coverage is None else coverage
    before = locks.copy()
    filters.apply(result, locks, coverage, config)
    np.testing.assert_array_equal(locks, before)
    return result


def test_normalize_defaults_and_integer_floats():
    assert filters.normalize() == dict.fromkeys(filters._LIMITS, 0)
    assert filters.normalize({"openRadius": 16.0})["openRadius"] == 16
    assert filters.normalize(filters._LIMITS) == filters._LIMITS


@pytest.mark.parametrize("name,maximum", filters._LIMITS.items())
@pytest.mark.parametrize("bad", [-1, True, "1", None, 0.5, float("inf"), float("-inf"), float("nan")])
def test_strict_config_rejects_nonfinite_nonintegers(name, maximum, bad):
    with pytest.raises(ValueError, match=name):
        filters.normalize({name: bad})


@pytest.mark.parametrize("name,maximum", filters._LIMITS.items())
def test_config_upper_limits(name, maximum):
    with pytest.raises(ValueError, match=name):
        filters.normalize({name: maximum + 1})


@pytest.mark.parametrize("config", [[], 1, "", {"typo": 1}, {"state": 2}])
def test_unknown_and_invalid_config(config):
    with pytest.raises(ValueError):
        filters.normalize(config)


def test_zero_config_noop_including_protected_and_uncovered():
    mask = np.array([[0, 1, 2], [2, 0, 1]], np.uint8)
    np.testing.assert_array_equal(run(mask, {}), mask)


def test_opening_breaks_narrow_bridge_and_closing_joins_gap():
    mask = np.ones((13, 19), np.uint8)
    mask[3:10, 1:7] = mask[3:10, 12:18] = 2
    mask[6, 7:12] = 2
    opened = run(mask, {"openRadius": 1})
    assert np.all(opened[6, 7:12] == 1)
    assert opened[6, 4] == opened[6, 15] == 2
    gap = np.full((11, 11), 2, np.uint8)
    gap[3:8, 5] = 1
    assert np.all(run(gap, {"closeRadius": 1})[3:8, 5] == 2)


def test_median_removes_speckles_and_erosion_shrinks_map_edges():
    mask = np.full((9, 9), 2, np.uint8)
    mask[4, 4] = 1
    assert run(mask, {"medianRadius": 1})[4, 4] == 2
    eroded = run(np.full((9, 9), 2), {"erodeRadius": 1})
    assert np.all(eroded[1:-1, 1:-1] == 2)
    assert np.all(eroded[[0, -1], :] == 1)
    assert np.all(eroded[:, [0, -1]] == 1)


def test_walkable_four_connectivity_and_minimum_threshold():
    mask = np.ones((9, 9), np.uint8)
    mask[2, 2] = mask[3, 3] = 2
    mask[6, 5:7] = 2
    result = run(mask, {"minWalkableArea": 2})
    assert result[2, 2] == result[3, 3] == 1
    assert np.all(result[6, 5:7] == 2)  # Equal-to-minimum survives.


def test_blocked_eight_connectivity_and_threshold():
    mask = np.full((9, 9), 2, np.uint8)
    mask[2, 2] = mask[3, 3] = mask[6, 6] = 1
    result = run(mask, {"minBlockedArea": 2})
    assert result[2, 2] == result[3, 3] == 1
    assert result[6, 6] == 2


def test_holes_exclude_edges_and_diagonal_unknown_or_uncovered():
    mask = np.full((15, 15), 2, np.uint8)
    mask[0:3, 2] = 1
    mask[4, 4] = mask[7, 7] = mask[10, 10] = mask[12, 3] = 1
    mask[6, 6] = 0  # Diagonally adjacent unknown.
    coverage = np.ones(mask.shape, bool)
    coverage[9, 9] = False  # Even if caller supplied a nonzero uncovered state.
    result = run(mask, {"fillHoleArea": 1}, coverage=coverage)
    assert result[4, 4] == result[12, 3] == 2
    assert result[7, 7] == result[10, 10] == 1
    assert np.all(result[:3, 2] == 1)
    assert result[6, 6] == 0 and result[9, 9] == mask[9, 9]


def test_hole_maximum_area_inclusive_and_larger_component_preserved():
    mask = np.full((11, 11), 2, np.uint8)
    mask[2, 2:4] = 1
    mask[6, 2:5] = 1
    result = run(mask, {"fillHoleArea": 2})
    assert np.all(result[2, 2:4] == 2)
    assert np.all(result[6, 2:5] == 1)


@pytest.mark.parametrize("field", filters._LIMITS)
def test_every_stage_preserves_locks_unknown_and_coverage(field):
    rng = np.random.default_rng(2026)
    mask = rng.integers(0, 3, (25, 27), dtype=np.uint8)
    locks = rng.random(mask.shape) < .3
    coverage = rng.random(mask.shape) < .9
    result = run(mask, {field: 2}, locks=locks, coverage=coverage)
    protected = locks | ~coverage | (mask == 0)
    np.testing.assert_array_equal(result[protected], mask[protected])
    assert set(np.unique(result)) <= {0, 1, 2}


def test_locks_reimposed_between_opening_primitives():
    mask = np.ones((11, 11), np.uint8)
    mask[5, 5] = 2
    locks = np.zeros(mask.shape, bool)
    locks[5, 5] = True
    opened = run(mask, {"openRadius": 1}, locks=locks)
    # The locked seed survives erosion and participates in subsequent dilation.
    assert np.all(opened[4:7, 4:7] == 2)


def test_pipeline_stage_order_and_current_mask():
    mask = np.ones((11, 11), np.uint8)
    mask[5, 5] = 2
    config = {"minWalkableArea": 2, "minBlockedArea": 122, "erodeRadius": 1}
    combined = run(mask, config)
    sequential = run(run(run(mask, {"minWalkableArea": 2}), {"minBlockedArea": 122}), {"erodeRadius": 1})
    np.testing.assert_array_equal(combined, sequential)
    assert combined[5, 5] == 2


@pytest.mark.parametrize("config", [{"medianRadius": 3}, {"openRadius": 2}, {"closeRadius": 2},
                                     {"erodeRadius": 3}, {"fillHoleArea": 20}, {"minWalkableArea": 5}])
def test_tile_halos_equal_single_tile(monkeypatch, config):
    rng = np.random.default_rng(74)
    mask = rng.integers(0, 3, (37, 41), dtype=np.uint8)
    locks = rng.random(mask.shape) < .07
    monkeypatch.setattr(filters, "TILE_SIDE", 100)
    expected = run(mask, config, locks)
    monkeypatch.setattr(filters, "TILE_SIDE", 7)
    np.testing.assert_array_equal(run(mask, config, locks), expected)


def test_components_cross_tiles_and_holes_adjacent_unknown_across_seam(monkeypatch):
    monkeypatch.setattr(filters, "TILE_SIDE", 4)
    mask = np.full((17, 17), 2, np.uint8)
    mask[7, 3:14] = 1
    mask[6, 14] = 0
    assert np.all(run(mask, {"fillHoleArea": 20})[7, 3:14] == 1)
    mask[6, 14] = 2
    assert np.all(run(mask, {"fillHoleArea": 10})[7, 3:14] == 1)
    assert np.all(run(mask, {"fillHoleArea": 11})[7, 3:14] == 2)


def test_ops_dispatch_before_state_validation_and_respect_preceding_edits():
    mask = np.ones((9, 9), np.uint8)
    locks = np.zeros(mask.shape, bool)
    coverage = np.ones(mask.shape, bool)
    image = np.zeros((*mask.shape, 3), np.uint8)
    rect = {"kind": "rect", "x": 4, "y": 4, "width": 1, "height": 1, "state": 2}
    ops.apply(mask, locks, coverage, image, [dict(rect, source="ai"),
              {"kind": "filter", "config": {"minWalkableArea": 2}}], None)
    assert mask[4, 4] == 1 and not locks.any()
    ops.apply(mask, locks, coverage, image, [rect,
              {"kind": "filter", "source": "manual", "config": {"minWalkableArea": 2}}], None)
    assert mask[4, 4] == 2 and locks.sum() == 1
    with pytest.raises(ValueError, match="256"):
        ops.apply(mask, locks, coverage, image, [{"kind": "filter"}] * 257, None)


def test_all_maximum_filter_values_on_tiny_map():
    mask = np.array([[0, 1, 2], [2, 2, 1], [1, 0, 2]], np.uint8)
    result = run(mask, filters._LIMITS)
    assert result[0, 0] == result[2, 1] == 0
    assert set(np.unique(result)) <= {0, 1, 2}


def test_locked_component_states_reimposed_before_later_stages():
    mask = np.ones((9, 9), np.uint8)
    mask[4, 4] = 2
    locks = np.zeros(mask.shape, bool)
    locks[4, 4] = True
    # Locked small foreground remains a seed even after area removal.
    result = run(mask, {"minWalkableArea": 2, "minBlockedArea": 81}, locks)
    assert np.all(result == 2)


def test_filter_noop_all_unknown_and_256_operations():
    mask = np.zeros((3, 4), np.uint8)
    locks = np.zeros(mask.shape, bool)
    coverage = np.ones(mask.shape, bool)
    ops.apply(mask, locks, coverage, np.zeros((*mask.shape, 3), np.uint8),
              [{"kind": "filter"}] * 256, None)
    assert not mask.any() and not locks.any()
    np.testing.assert_array_equal(run(mask, filters._LIMITS), mask)


def test_map_size_limit_before_allocation(monkeypatch):
    monkeypatch.setattr(filters, "MAX_PIXELS", 8)
    with pytest.raises(ValueError, match="尺寸限制"):
        run(np.ones((3, 3)), {"fillHoleArea": 1})


def test_erosion_matches_explicit_opencv_reference():
    mask = np.full((15, 15), 2, np.uint8)
    mask[7, 7] = 1
    expected = cv2.erode((mask == 2).astype(np.uint8), np.ones((5, 5), np.uint8),
                         borderType=cv2.BORDER_CONSTANT, borderValue=0) + 1
    np.testing.assert_array_equal(run(mask, {"erodeRadius": 2}), expected)
