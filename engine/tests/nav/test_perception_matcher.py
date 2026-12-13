"""Synthetic appearances deliberately avoid triangular/shape-based direction cues."""

import base64
import time

import cv2
import numpy as np
import pytest

from gamepilot.nav import perception_matcher as matcher


def appearance(seed=4):
    rng = np.random.default_rng(seed)
    image = np.full((41, 49, 3), 30, np.uint8)
    # A textured rectangular badge, whose semantic forward is manually defined.
    image[9:32, 11:38] = rng.integers(40, 240, (23, 27, 1), dtype=np.uint8)
    return image


def sample(image, identity="one", center=(24, 20), tip=(24, 2)):
    height, width = image.shape[:2]
    ok, encoded = cv2.imencode(".png", image)
    assert ok
    return {
        "id": identity,
        "image": "data:image/png;base64," + base64.b64encode(encoded).decode(),
        "width": width,
        "height": height,
        "polygon": [
            [11 / (width - 1), 9 / (height - 1)],
            [37 / (width - 1), 9 / (height - 1)],
            [37 / (width - 1), 31 / (height - 1)],
            [11 / (width - 1), 31 / (height - 1)],
        ],
        "center": [center[0] / (width - 1), center[1] / (height - 1)],
        "tip": [tip[0] / (width - 1), tip[1] / (height - 1)],
    }


def profile(*samples):
    return {"activeTargetId": "player", "targets": [{"id": "player", "samples": list(samples)}]}


def scene(image, angle=0, locations=((50, 40),)):
    # Independent OpenCV full-image rotation; don't use matcher's preparation.
    height, width = image.shape[:2]
    matrix = cv2.getRotationMatrix2D(((width - 1) / 2, (height - 1) / 2), -angle, 1)
    rotated = cv2.warpAffine(image, matrix, (width, height), borderValue=(30, 30, 30))
    canvas = np.full((140, 190, 3), 30, np.uint8)
    for x, y in locations:
        canvas[y : y + height, x : x + width] = rotated
    return canvas


@pytest.mark.parametrize("angle", [0, 40, 90, 180, 270, 320])
def test_non_triangle_rotation_and_manual_landmarks(angle):
    image = appearance()
    result = matcher.observe(scene(image, angle), profile(sample(image)))
    assert result["status"] == "matched", result
    chosen = result["selected"]
    assert matcher._angle_distance(chosen["angle"], angle) < 1
    assert np.linalg.norm(np.array(chosen["center"]) - [74, 60]) < 2
    expected_tip = np.array([74 + 18 * np.sin(np.radians(angle)), 60 - 18 * np.cos(np.radians(angle))])
    assert np.linalg.norm(np.array(chosen["tip"]) - expected_tip) < 2
    assert np.linalg.norm(np.array(chosen["tip"]) - chosen["center"]) == pytest.approx(18)
    x, y, width, height = chosen["bbox"]
    assert 0 <= x < x + width <= 190 and 0 <= y < y + height <= 140
    assert -1 <= chosen["score"] <= 1


def test_active_target_is_explicit_and_other_targets_do_not_participate():
    image = appearance()
    data = profile(sample(image))
    data["targets"].append({"id": "decoy", "samples": [sample(appearance(9))]})
    assert matcher.observe(scene(image), data)["status"] == "matched"
    data["activeTargetId"] = "decoy"
    assert matcher.observe(scene(image), data)["status"] == "not_found"
    for active in (None, "missing"):
        data["activeTargetId"] = active
        assert matcher.observe(scene(image), data) == {"status": "unconfigured", "candidates": []}
    assert matcher.observe(scene(image), profile())["status"] == "unconfigured"


def test_multiple_instances_are_ambiguous_not_arbitrarily_selected():
    image = appearance()
    result = matcher.observe(scene(image, locations=((15, 20), (110, 75))), profile(sample(image)))
    assert result["status"] == "ambiguous"
    assert "selected" not in result
    assert len(result["candidates"]) >= 2


def test_multiple_samples_deduplicate_same_instance_but_support_new_appearance():
    first, second = appearance(), appearance(7)
    data = profile(sample(first), sample(first, "duplicate"), sample(second, "new"))
    result = matcher.observe(scene(second, 90), data)
    assert result["status"] == "matched", result
    assert result["selected"]["sampleId"] == "new"
    result = matcher.observe(scene(first), data)
    assert result["status"] == "matched", result
    assert len(result["candidates"]) == 1


def test_inconsistent_manual_directions_are_ambiguous():
    image = appearance()
    result = matcher.observe(scene(image), profile(sample(image), sample(image, "opposite", tip=(24, 38))))
    assert result["status"] == "ambiguous"
    assert "selected" not in result


def test_no_target_and_constant_sample_or_frame():
    image = appearance()
    assert matcher.observe(np.full((140, 190, 3), 30, np.uint8), profile(sample(image)))["status"] == "not_found"
    assert matcher.observe(scene(appearance(123)), profile(sample(image)))["status"] == "not_found"
    flat = np.full_like(image, 180)
    assert matcher.observe(scene(flat), profile(sample(flat)))["status"] == "not_found"


def test_rotationally_symmetric_textured_appearance_cannot_claim_direction():
    image = np.full((41, 49, 3), 30, np.uint8)
    yy, xx = np.indices((23, 27))
    rings = ((np.sqrt((xx - 13) ** 2 + (yy - 11) ** 2).astype(int) % 4) * 50 + 40).astype(np.uint8)
    image[9:32, 11:38] = rings[:, :, None]
    result = matcher.observe(scene(image), profile(sample(image)))
    assert result["status"] == "ambiguous", result
    assert "selected" not in result


def test_endpoint_outside_polygon_survives_every_rotation():
    image = appearance()
    data = sample(image, center=(12, 10), tip=(48, 40))
    rotations = matcher._prepare(data)
    assert len(rotations) == 36 * len(matcher.SCALES)
    for rotation in rotations:
        assert np.linalg.norm(rotation.tip - rotation.center) == pytest.approx(np.hypot(36, 30) * rotation.scale)
    result = matcher.observe(scene(image, 90), profile(data))
    assert result["status"] == "matched", result
    # A semantic tip is allowed outside the matched appearance bbox.
    selected = result["selected"]
    assert np.linalg.norm(np.array(selected["tip"]) - selected["center"]) == pytest.approx(np.hypot(36, 30))


@pytest.mark.parametrize("change", ["coordinates", "polygon", "direction", "dimensions", "image"])
def test_invalid_sample_rejected(change):
    data = sample(appearance())
    if change == "coordinates":
        data["tip"] = [2, 0]
    elif change == "polygon":
        data["polygon"] = [[0, 0], [0, 0], [0, 0]]
    elif change == "direction":
        data["tip"] = data["center"]
    elif change == "dimensions":
        data["width"] += 1
    else:
        data["image"] = "not a png"
    with pytest.raises(ValueError):
        matcher.observe(scene(appearance()), profile(data))


def test_preflight_budgets_and_bounded_cache(monkeypatch):
    image = appearance()
    with pytest.raises(ValueError, match="input image"):
        matcher.observe(np.zeros((2049, 1, 3), np.uint8), profile(sample(image)))
    with pytest.raises(ValueError, match="sample budget"):
        matcher.observe(scene(image), profile(*[sample(image, str(i)) for i in range(9)]))
    monkeypatch.setattr(matcher, "_prepare", lambda _: pytest.fail("budget must run before template work"))
    with pytest.raises(ValueError, match="response pixel budget"):
        matcher.observe(np.zeros((1024, 1024, 3), np.uint8), profile(*[sample(image, str(i)) for i in range(3)]))


def test_template_budget_and_cache_content_invalidation(monkeypatch):
    image = appearance()
    data = sample(image)
    monkeypatch.setattr(matcher, "MAX_CACHE_ENTRIES", 2)
    with matcher._CACHE_LOCK:
        matcher._CACHE.clear()
    first = matcher._prepare(data)
    assert matcher._prepare(data) is first
    other = sample(image, tip=(24, 38))
    assert matcher._prepare(other) is not first
    matcher._prepare(sample(image, "third"))
    assert len(matcher._CACHE) <= 2
    assert sum(item[1] for item in matcher._CACHE.values()) <= matcher.MAX_CACHE_BYTES
    monkeypatch.setattr(matcher, "MAX_TEMPLATE_PIXELS", 10)
    with pytest.raises(ValueError, match="template exceeds"):
        matcher._prepare(sample(image, "not-cached"))


def test_request_memory_budget_rejects_before_correlations(monkeypatch):
    image = appearance()
    monkeypatch.setattr(matcher, "MAX_PREPARED_BYTES", 1)
    monkeypatch.setattr(matcher, "_scores", lambda *_: pytest.fail("memory preflight must precede correlations"))
    with pytest.raises(ValueError, match="memory budget"):
        matcher.observe(scene(image), profile(sample(image)))


def test_crowded_scene_peak_truncation_never_selects_one(monkeypatch):
    image = appearance()
    monkeypatch.setattr(matcher, "MAX_PEAKS", 1)
    result = matcher.observe(scene(image, locations=((15, 20), (110, 75))), profile(sample(image)))
    assert result["status"] == "ambiguous"
    assert "selected" not in result


def test_repeated_observations_reuse_preparation_with_practical_latency(monkeypatch):
    image = appearance()
    data = profile(sample(image))
    frame = scene(image, 90)
    matcher.observe(frame, data)
    monkeypatch.setattr(matcher, "_rotations", lambda *_: pytest.fail("cache miss"))
    start = time.perf_counter()
    for _ in range(3):
        assert matcher.observe(frame, data)["status"] == "matched"
    # A generous regression guard, not a promise of realtime on arbitrary devices.
    assert time.perf_counter() - start < 5
