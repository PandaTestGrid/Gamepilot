"""Replayable deterministic fixtures; these are not real-game acceptance evidence."""

import cv2
import numpy as np
import pytest

from gamepilot.nav import perception_matcher as matcher
from gamepilot.nav.shape_model import build_model, frame_evidence, make_pose, verify_edges
from tests.nav.test_perception_matcher import profile, sample


def icon():
    image = np.full((61, 65, 3), 25, np.uint8)
    # Flat non-triangular hooked badge. Direction is supplied by the annotator.
    cv2.rectangle(image, (17, 13), (25, 45), (210, 210, 210), -1)
    cv2.rectangle(image, (17, 37), (45, 45), (210, 210, 210), -1)
    cv2.rectangle(image, (36, 28), (45, 45), (210, 210, 210), -1)
    return image


def annotation(image):
    data = sample(image, center=(23, 38), tip=(23, 7))
    data["polygon"] = [[14 / 64, 10 / 60], [48 / 64, 10 / 60], [48 / 64, 48 / 60], [14 / 64, 48 / 60]]
    return data


def transformed(image, angle, scale, offset=(45, 35)):
    # Separate replay renderer, preserving complete object support.
    matrix = cv2.getRotationMatrix2D((32, 30), -angle, scale)
    matrix[:, 2] += offset
    canvas = cv2.warpAffine(image, matrix, (170, 150), borderValue=(25, 25, 25))
    center = matrix[:, :2] @ [23, 38] + matrix[:, 2]
    tip = matrix[:, :2] @ [23, 7] + matrix[:, 2]
    return canvas, center, tip


@pytest.mark.parametrize("angle,scale", [(0, 1), (90, 1), (180, 0.85), (270, 1.15), (40, 1), (35, 1), (27, 1.05)])
def test_flat_non_triangle_rotation_scale_replay(angle, scale):
    image = icon()
    canvas, center, tip = transformed(image, angle, scale)
    result = matcher.observe(canvas, profile(annotation(image)))
    assert result["status"] == "matched", result
    chosen = result["selected"]
    assert np.linalg.norm(np.array(chosen["center"]) - center) <= 3
    assert np.linalg.norm(np.array(chosen["tip"]) - tip) <= 4
    assert matcher._angle_distance(chosen["angle"], angle) <= 6


def test_mask_with_constant_interior_uses_real_background_transition():
    image = np.full((55, 55, 3), 25, np.uint8)
    image[15:40, 18:31] = 210
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mask = np.zeros(gray.shape, np.uint8)
    mask[15:40, 18:31] = 1
    assert gray[mask != 0].std() == 0
    model = build_model(gray, mask, np.array([24, 30]), np.array([24, 10]), 65536)
    assert model is not None and model.edges.sum() >= 8
    # Rectangle is 180-degree symmetric; never invent semantic forward.
    data = sample(image, center=(24, 30), tip=(24, 10))
    data["polygon"] = [[18 / 54, 15 / 54], [30 / 54, 15 / 54], [30 / 54, 39 / 54], [18 / 54, 39 / 54]]
    canvas = np.full((100, 100, 3), 25, np.uint8)
    canvas[20:75, 20:75] = image
    result = matcher.observe(canvas, profile(data))
    assert result["status"] == "ambiguous", result
    assert "selected" not in result


def test_rectangle_annotation_never_becomes_fake_object_contour():
    gray = np.full((70, 90), 100, np.float32)
    mask = np.zeros(gray.shape, np.uint8)
    mask[10:60, 20:75] = 1
    assert build_model(gray, mask, np.array([40, 40]), np.array([40, 15]), 65536) is None


def test_signed_gradients_reject_contrast_inverted_distractor():
    image = icon()
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mask = np.zeros(gray.shape, np.uint8)
    mask[10:49, 14:49] = 1
    model = build_model(gray, mask, np.array([23, 38]), np.array([23, 7]), 65536)
    pose = make_pose(model, 0, 1)
    # Build exact pose raster only for verifier unit test.
    exact = np.full(pose.mask.shape, 25, np.float32)
    exact[pose.mask != 0] = pose.template[pose.mask != 0] + float((model.gray * model.mask).sum() / model.mask.sum())
    forward, reverse, orientation = verify_edges(frame_evidence(exact), pose, 0, 0)
    assert min(forward, reverse, orientation) > 0.8
    inverted = frame_evidence(255 - exact)
    assert verify_edges(inverted, pose, 0, 0)[2] < 0.4


def test_similar_silhouette_missing_hook_is_not_the_taught_target():
    image = icon()
    distractor = image.copy()
    distractor[28:37, 36:46] = 25
    canvas, _, _ = transformed(distractor, 0, 1)
    result = matcher.observe(canvas, profile(annotation(image)))
    assert result["status"] != "matched", result


def test_boundary_truncation_does_not_report_full_object():
    image = icon()
    canvas, _, _ = transformed(image, 0, 1, offset=(-42, -25))
    result = matcher.observe(canvas, profile(annotation(image)))
    assert result["status"] == "not_found", result


def test_same_shape_on_different_nonuniform_background():
    image = icon()
    yy, xx = np.indices(image.shape[:2])
    background = (55 + 12 * np.sin(xx / 6) + 9 * np.cos(yy / 5)).astype(np.uint8)
    changed = np.repeat(background[:, :, None], 3, axis=2)
    changed[image[:, :, 0] == 210] = 210
    canvas, center, _ = transformed(changed, 27, 1.05)
    result = matcher.observe(canvas, profile(annotation(image)))
    assert result["status"] == "matched", result
    assert np.linalg.norm(np.array(result["selected"]["center"]) - center) <= 3


def test_refinement_exhaustion_cannot_be_unique(monkeypatch):
    monkeypatch.setattr(matcher, "MAX_REFINEMENTS", 0)
    canvas, _, _ = transformed(icon(), 35, 1)
    result = matcher.observe(canvas, profile(annotation(icon())))
    assert result["status"] != "matched"
