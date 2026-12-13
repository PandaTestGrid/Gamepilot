"""Independent synthetic fixed-ROI replays, not real-game acceptance evidence."""

import base64
import time
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav import fixed_arrow_matcher as matcher


def fixture(kind="hook", background=(24, 36, 48)):
    image = np.full((100, 120, 3), background, np.uint8)
    mask = np.zeros(image.shape[:2], np.uint8)
    if kind == "hook":
        mask[35:66, 56:65] = 1
        mask[57:66, 56:82] = 1
        mask[48:66, 73:82] = 1
    elif kind == "arrow":
        cv2.fillPoly(mask, [np.array([[60, 25], [45, 45], [55, 45], [55, 65], [65, 65], [65, 45], [75, 45]])], 1)
    elif kind == "symmetric":
        mask[35:66, 55:66] = 1
    image[mask != 0] = (20, 210, 240)
    return image, mask


def sample(image, identity="last"):
    _, png = cv2.imencode(".png", image)
    return {
        "id": identity,
        "image": "data:image/png;base64," + base64.b64encode(png).decode(),
        "width": image.shape[1],
        "height": image.shape[0],
        "polygon": [[35 / 119, 15 / 99], [90 / 119, 15 / 99], [90 / 119, 80 / 99], [35 / 119, 80 / 99]],
        "center": [60 / 119, 50 / 99],
        "tip": [60 / 119, 10 / 99],
    }


def profile(*samples):
    return {"activeTargetId": "player", "targets": [{"id": "player", "samples": list(samples)}]}


def replay(mask, angle, shift=(0, 0), background="textured"):
    yy, xx = np.indices(mask.shape)
    if background == "textured":
        image = np.zeros((*mask.shape, 3), np.uint8)
        image[:, :, 0] = (80 + 20 * np.sin(xx / 3)).astype(np.uint8)
        image[:, :, 1] = (60 + 15 * np.cos(yy / 4)).astype(np.uint8)
        image[:, :, 2] = 90
    else:
        image = np.full((*mask.shape, 3), (120, 45, 15), np.uint8)
    matrix = cv2.getRotationMatrix2D((60, 50), -angle, 1)
    matrix[:, 2] += shift
    rotated = cv2.warpAffine(mask, matrix, (mask.shape[1], mask.shape[0]), flags=cv2.INTER_NEAREST)
    image[rotated != 0] = (20, 210, 240)
    return image


@pytest.mark.parametrize("kind", ["hook", "arrow"])
@pytest.mark.parametrize("angle", [0, 27, 90, 183, 270, 359])
def test_rotation_non_grid_different_background_and_landmarks(kind, angle):
    image, mask = fixture(kind)
    result = matcher.observe(replay(mask, angle, (2, -1)), profile(sample(image)))
    assert result["status"] == "matched", result
    chosen = result["selected"]
    assert matcher._distance(chosen["angle"], angle) <= 2
    assert np.linalg.norm(np.array(chosen["center"]) - [62, 49]) <= 1.5
    expected = np.array([62 + 40 * np.sin(np.radians(angle)), 49 - 40 * np.cos(np.radians(angle))])
    assert np.linalg.norm(np.array(chosen["tip"]) - expected) <= 2
    assert np.linalg.norm(np.array(chosen["tip"]) - chosen["center"]) == pytest.approx(40)
    assert 0 <= chosen["score"] <= 1


def test_tip_is_background_not_color_sample_and_latest_sample_selected():
    image, mask = fixture()
    old = sample(np.full_like(image, 100), "invalid-old")
    data = sample(image)
    assert not np.array_equal(image[10, 60], image[50, 60])
    result = matcher.observe(replay(mask, 43), profile(old, data))
    assert result["status"] == "matched"
    assert result["selected"]["sampleId"] == "last"


def test_symmetric_rectangle_rejects_180_direction():
    image, mask = fixture("symmetric")
    result = matcher.observe(replay(mask, 27), profile(sample(image)))
    assert result["status"] == "ambiguous", result
    assert "selected" not in result
    assert any(matcher._distance(c["angle"], result["candidates"][0]["angle"]) > 170 for c in result["candidates"])


def test_disappeared_target_and_complete_translation_within_fixed_roi():
    image, mask = fixture()
    assert matcher.observe(np.full_like(image, 80), profile(sample(image)))["status"] == "not_found"
    # A full icon translated within the explicitly supplied ROI is valid; the
    # semantic click is not a physical pivot or a fixed-position requirement.
    assert matcher.observe(replay(mask, 0, (25, 0)), profile(sample(image)))["status"] == "matched"


def test_double_same_color_instance_is_ambiguous():
    image, mask = fixture("arrow")
    current = replay(mask, 0)
    shifted = cv2.warpAffine(mask, np.float32([[1, 0, 35], [0, 1, 0]]), (120, 100))
    current[shifted != 0] = (20, 210, 240)
    result = matcher.observe(current, profile(sample(image)))
    assert result["status"] == "ambiguous", result


def test_similar_same_color_wrong_shape_is_rejected():
    image, _ = fixture("hook")
    _, wrong = fixture("arrow")
    assert matcher.observe(replay(wrong, 0), profile(sample(image)))["status"] == "not_found"


def test_tight_polygon_not_a_synthetic_contour():
    image, mask = fixture("arrow")
    data = sample(image)
    points = [[60, 25], [45, 45], [55, 45], [55, 65], [65, 65], [65, 45], [75, 45]]
    data["polygon"] = [[x / 119, y / 99] for x, y in points]
    assert matcher.observe(replay(mask, 27), profile(data))["status"] == "matched"


def test_one_pixel_annotation_inset_keeps_complete_source_mask():
    image, mask = fixture("arrow")
    data = sample(image)
    # Human outline is one pixel inside the source on the bottom edge.
    points = [[60, 25], [45, 45], [55, 45], [55, 64], [65, 64], [65, 45], [75, 45]]
    data["polygon"] = [[x / 119, y / 99] for x, y in points]
    reference = matcher._prepare(data)
    assert reference.area == int(mask.sum())  # no polygon clipping or invented contour
    assert matcher.observe(replay(mask, 183), profile(data))["status"] == "matched"


def test_material_annotation_spill_still_rejects_in_chinese():
    image, _ = fixture("arrow")
    data = sample(image)
    points = [[60, 25], [45, 45], [55, 45], [55, 55], [65, 55], [65, 45], [75, 45]]
    data["polygon"] = [[x / 119, y / 99] for x, y in points]
    with pytest.raises(ValueError, match="参考箭头选区未覆盖完整色域"):
        matcher.observe(image, profile(data))


def test_invalid_or_boundary_reference_has_explicit_errors():
    image, _ = fixture()
    for data in [sample(np.full_like(image, 70)), {**sample(image), "center": [0.1, 0.1]}]:
        with pytest.raises(ValueError):
            matcher.observe(image, profile(data))
    boundary = image.copy()
    boundary[:51, 56:65] = (20, 210, 240)
    data = sample(boundary)
    data["polygon"] = [[0, 0], [1, 0], [1, 1], [0, 1]]
    with pytest.raises(ValueError, match="boundary"):
        matcher.observe(boundary, profile(data))


def test_budget_size_change_and_unconfigured():
    image, _ = fixture()
    assert matcher.observe(image, {"activeTargetId": None, "targets": []})["status"] == "unconfigured"
    with pytest.raises(ValueError, match="dimensions changed"):
        matcher.observe(np.zeros((99, 120, 3), np.uint8), profile(sample(image)))
    with pytest.raises(ValueError, match="budget"):
        matcher.observe(np.zeros((513, 20, 3), np.uint8), profile(sample(image)))


def test_same_color_background_connected_to_arrow_is_ambiguous():
    image, mask = fixture("arrow")
    current = replay(mask, 0)
    current[40:75, 61:108] = (20, 210, 240)
    assert matcher.observe(current, profile(sample(image)))["status"] == "ambiguous"


def test_center_color_cluster_handles_narrow_solid_shaft():
    image = np.full((100, 120, 3), (24, 36, 48), np.uint8)
    mask = np.zeros((100, 120), np.uint8)
    mask[30:61, 59:62] = 1
    mask[57:62, 59:77] = 1
    image[mask != 0] = (20, 210, 240)
    result = matcher.observe(replay(mask, 27), profile(sample(image)))
    assert result["status"] == "matched", result


@pytest.mark.parametrize("angle", [27, 90, 180, 183, 270, 359])
def test_physical_rotation_pivot_differs_from_semantic_center(angle):
    image, mask = fixture("arrow")
    matrix = cv2.getRotationMatrix2D((70, 58), -angle, 1)
    rotated = cv2.warpAffine(mask, matrix, (120, 100), flags=cv2.INTER_NEAREST)
    current = np.full_like(image, (24, 36, 48))
    current[rotated != 0] = (20, 210, 240)
    result = matcher.observe(current, profile(sample(image)))
    assert result["status"] == "matched", result
    center = matrix[:, :2] @ [60, 50] + matrix[:, 2]
    tip = matrix[:, :2] @ [60, 10] + matrix[:, 2]
    assert np.linalg.norm(np.array(result["selected"]["center"]) - center) < 1.8
    assert np.linalg.norm(np.array(result["selected"]["tip"]) - tip) < 2.5


@pytest.mark.parametrize("color", [(245, 245, 245), (220, 220, 10)])
def test_white_and_cyan_remain_supported(color):
    image, mask = fixture("arrow")
    image[mask != 0] = color
    assert matcher.observe(image, profile(sample(image)))["status"] == "matched"


def diagnostic_capture_reference():
    # Constructed annotation for this supplied screenshot, NOT the missing user
    # original reference/profile. Rectangle deliberately includes neutral wedge.
    root = Path(__file__).parent / "fixtures"
    image = cv2.imread(str(root / "fixed_arrow_capture.png"))
    height, width = image.shape[:2]
    data = sample(image)
    data["polygon"] = [[x / (width - 1), y / (height - 1)] for x, y in [(104, 88), (165, 88), (165, 140), (104, 140)]]
    data["center"] = [135 / (width - 1), 112 / (height - 1)]
    data["tip"] = [110 / (width - 1), 105 / (height - 1)]
    return image, data


def test_real_textured_gold_capture_coverage_without_neutral_wedge():
    image, data = diagnostic_capture_reference()
    reference = matcher._prepare(data)
    segmented = matcher._segment(image, reference.color, reference.tolerance) != 0
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
    # Diagnostic broad visible-gold metric, independent of production color model.
    visible = (lab[:, :, 1] > 122) & (lab[:, :, 2] > 142) & (lab[:, :, 0] > 100)
    assert (segmented & visible).sum() / visible.sum() > 0.97
    assert segmented[113:140, 166:195].sum() == 0  # visible gray light cone interior
    assert 700 <= reference.area <= 850
    assert matcher.observe(image, profile(data))["status"] == "matched"


def test_real_cross_capture_chroma_transfer_excludes_gray_wedge_and_red_markup():
    _, data = diagnostic_capture_reference()
    reference = matcher._prepare(data)
    image = cv2.imread(str(Path(__file__).parent / "fixtures/fixed_arrow_capture_cross.png"))
    segmented = matcher._segment(image, reference.color, reference.tolerance) != 0
    region = np.zeros(image.shape[:2], np.uint8)
    # Independent hand-marked arrow region, excluding user red markup.
    cv2.fillPoly(region, [np.array([[58, 80], [93, 35], [92, 62], [115, 78], [86, 76]], np.int32)], 1)
    lab = cv2.cvtColor(image, cv2.COLOR_BGR2LAB)
    red_markup = (image[:, :, 2].astype(int) > image[:, :, 1].astype(int) + 60) & (image[:, :, 2] > 150)
    gold = (region != 0) & ~red_markup & (lab[:, :, 1] > 122) & (lab[:, :, 2] > 142) & (lab[:, :, 0] > 100)
    assert gold.sum() > 450
    assert (segmented & gold).sum() / gold.sum() > 0.93
    assert segmented[85:130, 110:160].sum() == 0  # neutral wedge, not gold
    # Different screenshot dimensions are NOT an observe/framepair replay.
    with pytest.raises(ValueError, match="dimensions changed"):
        matcher.observe(image, profile(data))


def test_analyze_mask_and_reason_do_not_leak_into_observe():
    image, mask = fixture("arrow")
    data = profile(sample(image))
    analyzed = matcher.analyze(replay(mask, 27), data)
    assert analyzed["reason"] == "matched"
    assert analyzed["_mask"].dtype == np.uint8
    assert analyzed["_mask"].shape == image.shape[:2]
    assert set(np.unique(analyzed["_mask"])) <= {0, 255}
    assert analyzed["diagnostics"]["bestScore"] >= matcher.MIN_SCORE
    assert "_mask" not in matcher.observe(image, data)
    unconfigured = matcher.analyze(image, {"activeTargetId": None, "targets": []})
    assert unconfigured["reason"] == "unconfigured"
    assert not unconfigured["_mask"].any()
    assert matcher.analyze(np.full_like(image, 50), data)["reason"] == "no_foreground"
    _, wrong = fixture("hook")
    assert matcher.analyze(replay(wrong, 0), data)["reason"] == "shape_mismatch"


@pytest.mark.parametrize("angle", [27, 90, 183, 270, 359])
def test_real_textured_reference_independent_rendered_rigid_replay(angle):
    image, data = diagnostic_capture_reference()
    reference = matcher._prepare(data)
    mask = matcher._segment(image, reference.color, reference.tolerance)
    # Ground truth comes from this explicit transform, not an unavailable profile.
    matrix = cv2.getRotationMatrix2D((145, 118), -angle, 1)
    warped = cv2.warpAffine(image, matrix, (image.shape[1], image.shape[0]))
    foreground = cv2.warpAffine(mask, matrix, (image.shape[1], image.shape[0]), flags=cv2.INTER_NEAREST)
    current = np.full_like(image, (25, 28, 30))
    current[foreground != 0] = warped[foreground != 0]
    result = matcher.analyze(current, profile(data))
    assert result["status"] == "matched", {key: value for key, value in result.items() if key != "_mask"}
    expected = matrix[:, :2] @ reference.center + matrix[:, 2]
    expected_tip = matrix[:, :2] @ reference.tip + matrix[:, 2]
    assert np.linalg.norm(np.array(result["selected"]["center"]) - expected) < 3
    assert np.linalg.norm(np.array(result["selected"]["tip"]) - expected_tip) < 3


def test_third_capture_padding_only_cross_mask_diagnostic():
    image, data = diagnostic_capture_reference()
    third = cv2.imread(str(Path(__file__).parent / "fixtures/fixed_arrow_capture_third.png"))
    padded = np.full_like(image, (25, 28, 30))
    padded[: third.shape[0], : third.shape[1]] = third
    result = matcher.analyze(padded, profile(data))
    assert result["reason"] == "matched"
    assert result["diagnostics"]["componentAreas"] == [780, 1]
    assert result["diagnostics"]["bestScore"] > 0.90
    assert result["diagnostics"]["scoreMargin"] > matcher.MARGIN
    assert not result["_mask"][65:115, 45:100].any()
    # Padding is diagnostic only: no real ROI or cross-frame angular truth claim.


def test_cache_bounded_and_reused(monkeypatch):
    image, mask = fixture()
    data = sample(image)
    matcher.observe(replay(mask, 27), profile(data))
    assert matcher._prepare(data) is matcher._prepare(data)
    monkeypatch.setattr(matcher, "MAX_CACHE_ENTRIES", 2)
    for index in range(4):
        matcher._prepare(sample(image, str(index)))
    assert len(matcher._CACHE) <= 2
    assert sum(item[1] for item in matcher._CACHE.values()) <= matcher.MAX_CACHE_BYTES
    start = time.perf_counter()
    for _ in range(3):
        assert matcher.observe(replay(mask, 27), profile(data))["status"] == "matched"
    assert time.perf_counter() - start < 3
