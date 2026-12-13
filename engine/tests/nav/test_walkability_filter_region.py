"""Regional filters read global context but publish only the chosen rectangle."""
import numpy as np
import pytest

from gamepilot.nav import walkability_filters as filters
from gamepilot.nav import walkability_ops as ops


def apply(mask, config, region=None, *, locks=None, coverage=None, preceding=()):
    result = mask.copy()
    locks = np.zeros(mask.shape, bool) if locks is None else locks.copy()
    coverage = np.ones(mask.shape, bool) if coverage is None else coverage.copy()
    before_locks, before_coverage = locks.copy(), coverage.copy()
    operation = {"kind": "filter", "config": config}
    if region is not None:
        operation["region"] = region
    ops.apply(result, locks, coverage, np.zeros((*mask.shape, 3), np.uint8),
              [*preceding, operation], None)
    np.testing.assert_array_equal(locks, before_locks)
    np.testing.assert_array_equal(coverage, before_coverage)
    return result


@pytest.mark.parametrize("config", [
    {"medianRadius": 1}, {"openRadius": 1}, {"closeRadius": 1},
    {"minWalkableArea": 4}, {"minBlockedArea": 4}, {"fillHoleArea": 4},
    {"erodeRadius": 1}, dict.fromkeys(filters._LIMITS, 1),
])
def test_region_equals_global_pipeline_inside_and_original_outside(monkeypatch, config):
    monkeypatch.setattr(filters, "TILE_SIDE", 4)
    rng = np.random.default_rng(81)
    mask = rng.integers(0, 3, (17, 19), dtype=np.uint8)
    locks = rng.random(mask.shape) < .15
    coverage = rng.random(mask.shape) < .9
    region = {"x": 3, "y": 4, "width": 9, "height": 8}
    global_result = apply(mask, config, locks=locks, coverage=coverage)
    result = apply(mask, config, region, locks=locks, coverage=coverage)
    expected = mask.copy()
    expected[4:12, 3:12] = global_result[4:12, 3:12]
    np.testing.assert_array_equal(result, expected)
    protected = locks | ~coverage | (mask == 0)
    np.testing.assert_array_equal(result[protected], mask[protected])


def test_morphology_reads_outside_region_without_region_edge_erosion():
    mask = np.full((9, 9), 2, np.uint8)
    region = {"x": 3, "y": 3, "width": 3, "height": 3}
    np.testing.assert_array_equal(apply(mask, {"erodeRadius": 1}, region), mask)
    mask[4, 2] = 1  # Outside blocked neighbor affects the selected left column.
    result = apply(mask, {"erodeRadius": 1}, region)
    assert np.all(result[3:6, 3] == 1)
    assert np.all(result[3:6, 4:6] == 2)
    assert result[3, 2] == mask[3, 2]


def test_multistage_context_includes_filtered_pixels_outside_region():
    mask = np.full((11, 11), 2, np.uint8)
    mask[4, 5] = 1  # Median removes this outside speckle before erosion.
    region = {"x": 5, "y": 5, "width": 1, "height": 1}
    result = apply(mask, {"medianRadius": 1, "erodeRadius": 1}, region)
    assert result[5, 5] == 2  # Erosion must see the temporarily removed speckle.
    assert result[4, 5] == 1  # Full-context temporary change is not published.
    np.testing.assert_array_equal(result, mask)


def test_component_area_counts_pixels_outside_selection():
    mask = np.ones((9, 9), np.uint8)
    mask[4, 2:7] = 2
    region = {"x": 4, "y": 4, "width": 1, "height": 1}
    np.testing.assert_array_equal(apply(mask, {"minWalkableArea": 5}, region), mask)
    result = apply(mask, {"minWalkableArea": 6}, region)
    assert result[4, 4] == 1
    assert np.all(result[4, [2, 3, 5, 6]] == 2)


@pytest.mark.parametrize("barrier", ["unknown", "uncovered", "edge"])
def test_holes_retain_global_unknown_uncovered_and_edge_context(barrier):
    mask = np.full((11, 11), 2, np.uint8)
    mask[5, 3:8] = 1
    coverage = np.ones(mask.shape, bool)
    if barrier == "unknown":
        mask[4, 2] = 0
    elif barrier == "uncovered":
        coverage[4, 2] = False
    else:
        mask[5, :3] = 1
    region = {"x": 5, "y": 5, "width": 1, "height": 1}
    np.testing.assert_array_equal(apply(mask, {"fillHoleArea": 10}, region, coverage=coverage), mask)


def test_region_respects_preceding_edit_and_leaves_later_filter_global():
    mask = np.ones((9, 9), np.uint8)
    paint = {"kind": "rect", "x": 4, "y": 4, "width": 1, "height": 1,
             "state": 2, "source": "ai"}
    region = {"x": 4, "y": 4, "width": 1, "height": 1}
    result = apply(mask, {"minWalkableArea": 2}, region, preceding=[paint])
    np.testing.assert_array_equal(result, mask)
    result = apply(mask, {"minBlockedArea": 82}, preceding=[
        paint, {"kind": "filter", "config": {"minWalkableArea": 2}, "region": region}])
    assert np.all(result == 2)


@pytest.mark.parametrize("region", [
    None, [], "all", {}, {"x": 0, "y": 0, "width": 1},
    {"x": -1, "y": 0, "width": 1, "height": 1},
    {"x": 9, "y": 0, "width": 1, "height": 1},
    {"x": 0, "y": 9, "width": 1, "height": 1},
    {"x": 8, "y": 0, "width": 2, "height": 1},
    {"x": 0, "y": 8, "width": 1, "height": 2},
])
def test_invalid_explicit_region_rejected_before_modification(region):
    mask = np.full((9, 9), 2, np.uint8)
    before = mask.copy()
    with pytest.raises(ValueError):
        ops.apply(mask, np.zeros(mask.shape, bool), np.ones(mask.shape, bool),
                  np.zeros((*mask.shape, 3), np.uint8),
                  [{"kind": "filter", "config": {"erodeRadius": 1}, "region": region}], None)
    np.testing.assert_array_equal(mask, before)


@pytest.mark.parametrize("field", ["x", "y", "width", "height"])
@pytest.mark.parametrize("value", [True, "1", 0.5, float("inf"), float("nan"), None])
def test_region_integer_validation(field, value):
    region = dict(x=1, y=1, width=2, height=2)
    region[field] = value
    with pytest.raises(ValueError, match=field):
        apply(np.full((9, 9), 2, np.uint8), {}, region)


@pytest.mark.parametrize("field", ["width", "height"])
@pytest.mark.parametrize("value", [0, -1])
def test_region_dimensions_must_be_positive(field, value):
    region = dict(x=1, y=1, width=2, height=2)
    region[field] = value
    with pytest.raises(ValueError, match=field):
        apply(np.full((9, 9), 2, np.uint8), {}, region)


def test_region_uses_existing_pixel_bound(monkeypatch):
    monkeypatch.setattr(ops, "MAX_REGION_PIXELS", 8)
    mask = np.full((9, 9), 2, np.uint8)
    with pytest.raises(ValueError, match="1600"):
        apply(mask, {}, dict(x=0, y=0, width=3, height=3))
    np.testing.assert_array_equal(apply(mask, {}, dict(x=0, y=0, width=4, height=2)), mask)
    # Omitted regions retain the original whole-map behavior, not the explicit-region limit.
    assert np.all(apply(mask, {"erodeRadius": 1})[0] == 1)


def test_integer_float_full_map_region_matches_omitted_region():
    mask = np.full((9, 9), 2, np.uint8)
    region = dict(x=0.0, y=0.0, width=9.0, height=9.0)
    np.testing.assert_array_equal(apply(mask, {"erodeRadius": 1}, region),
                                  apply(mask, {"erodeRadius": 1}))


def test_unknown_filter_config_stays_strict_with_region():
    with pytest.raises(ValueError, match="未知"):
        apply(np.ones((9, 9), np.uint8), {"region": {}}, dict(x=0, y=0, width=1, height=1))
