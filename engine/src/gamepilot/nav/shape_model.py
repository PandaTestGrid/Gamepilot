"""Deterministic taught appearance/edge evidence, without training or shape priors.

The annotation polygon selects evidence; it is never rendered as an image edge.
A bounded three-pixel context ring retains actual object/background transitions.
Semantic center/forward are landmarks, not quantities inferred from contours.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

CONTEXT_RING = 3
MIN_EDGE_PIXELS = 8


@dataclass(frozen=True)
class ShapeModel:
    gray: np.ndarray
    mask: np.ndarray
    polygon: np.ndarray
    edges: np.ndarray
    gx: np.ndarray
    gy: np.ndarray
    center: np.ndarray
    tip: np.ndarray


@dataclass(frozen=True)
class ShapePose:
    template: np.ndarray
    mask: np.ndarray
    energy: float
    center: np.ndarray
    tip: np.ndarray
    radius: float
    edges: np.ndarray
    gx: np.ndarray
    gy: np.ndarray
    bbox: tuple[int, int, int, int]
    angle: float
    scale: float
    source: ShapeModel


@dataclass(frozen=True)
class FrameEvidence:
    edges: np.ndarray
    distance: np.ndarray
    gx: np.ndarray
    gy: np.ndarray


def frame_evidence(gray: np.ndarray) -> FrameEvidence:
    source = np.clip(gray, 0, 255).astype(np.uint8)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    magnitude = np.maximum(np.hypot(gx, gy), 1e-6)
    edges = cv2.Canny(source, 40, 100) != 0
    distance = cv2.distanceTransform((~edges).astype(np.uint8), cv2.DIST_L2, 3)
    return FrameEvidence(edges, distance, gx / magnitude, gy / magnitude)


def build_model(
    gray: np.ndarray, polygon_mask: np.ndarray, center: np.ndarray, tip: np.ndarray, max_pixels: int
) -> ShapeModel | None:
    """Extract only edges present in the source, including finite boundary context."""
    ys, xs = np.nonzero(polygon_mask)
    left = max(0, int(xs.min()) - CONTEXT_RING)
    top = max(0, int(ys.min()) - CONTEXT_RING)
    right = min(gray.shape[1], int(xs.max()) + CONTEXT_RING + 1)
    bottom = min(gray.shape[0], int(ys.max()) + CONTEXT_RING + 1)
    if (right - left) * (bottom - top) > max_pixels:
        raise ValueError("polygon template exceeds pixel budget")
    # Compute gradients BEFORE masking/cropping: otherwise polygon edges become
    # invented appearance evidence and uniform screenshots acquire fake contours.
    evidence = frame_evidence(gray)
    support = cv2.dilate(polygon_mask, np.ones((7, 7), np.uint8))
    region = np.s_[top:bottom, left:right]
    mask = support[region].astype(np.float32)
    edges = evidence.edges[region] & (mask != 0)
    crop = gray[region].copy()
    if edges.sum() < MIN_EDGE_PIXELS or float(crop[mask != 0].std()) < 5:
        return None
    return ShapeModel(
        crop,
        mask,
        polygon_mask[region].copy(),
        edges,
        evidence.gx[region].copy(),
        evidence.gy[region].copy(),
        center - [left, top],
        tip - [left, top],
    )


def make_pose(model: ShapeModel, angle: float, scale: float) -> ShapePose | None:
    height, width = model.gray.shape
    matrix = cv2.getRotationMatrix2D((0, 0), -angle, scale)
    corners = np.array([[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]], float)
    corners = corners @ matrix[:, :2].T
    lower = np.floor(corners.min(axis=0)) - 1
    upper = np.ceil(corners.max(axis=0)) + 1
    matrix[:, 2] -= lower
    size = tuple((upper - lower + 1).astype(int))
    weights = cv2.warpAffine(model.mask, matrix, size)
    mask = (weights >= 0.99).astype(np.float32)
    values = cv2.warpAffine(model.gray * model.mask, matrix, size)
    rotated = values / np.maximum(weights, 1e-6)
    count = float(mask.sum())
    if count < 9:
        return None
    template = (rotated - float((rotated * mask).sum() / count)) * mask
    energy = float(np.square(template).sum())
    if energy < count * 25:
        return None
    edges = cv2.warpAffine(model.edges.astype(np.uint8), matrix, size, flags=cv2.INTER_NEAREST) != 0
    gx = cv2.warpAffine(model.gx, matrix, size)
    gy = cv2.warpAffine(model.gy, matrix, size)
    # Rotate signed unit gradient vectors, independently of the scale factor.
    linear = matrix[:, :2] / scale
    rx, ry = linear[0, 0] * gx + linear[0, 1] * gy, linear[1, 0] * gx + linear[1, 1] * gy
    magnitude = np.maximum(np.hypot(rx, ry), 1e-6)
    polygon = cv2.warpAffine(model.polygon, matrix, size, flags=cv2.INTER_NEAREST)
    ys, xs = np.nonzero(polygon)
    bbox = (int(xs.min()), int(ys.min()), int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1))
    return ShapePose(
        template,
        mask,
        energy,
        matrix[:, :2] @ model.center + matrix[:, 2],
        matrix[:, :2] @ model.tip + matrix[:, 2],
        math.sqrt(float(model.polygon.sum())) * scale,
        edges,
        rx / magnitude,
        ry / magnitude,
        bbox,
        angle,
        scale,
        model,
    )


def verify_edges(frame: FrameEvidence, pose: ShapePose, x: int, y: int) -> tuple[float, float, float]:
    """Return forward coverage, reverse coverage, signed gradient agreement.

    Both directions are needed: a small portion of a busy distractor must not count
    as the complete taught appearance. One-pixel neighborhoods tolerate rasterization.
    """
    height, width = pose.mask.shape
    patch = frame.edges[y : y + height, x : x + width] & (pose.mask != 0)
    if pose.edges.sum() < MIN_EDGE_PIXELS or patch.sum() < MIN_EDGE_PIXELS:
        return 0.0, 0.0, 0.0
    forward = float((frame.distance[y : y + height, x : x + width][pose.edges] <= 1.5).mean())
    distance = cv2.distanceTransform((~pose.edges).astype(np.uint8), cv2.DIST_L2, 3)
    reverse = float((distance[patch] <= 1.5).mean())
    # Search a bounded 3x3 neighborhood for matching signed edge orientation.
    ys, xs = np.nonzero(pose.edges)
    best = np.zeros(len(xs), np.float32)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            fy = np.clip(y + ys + dy, 0, frame.edges.shape[0] - 1)
            fx = np.clip(x + xs + dx, 0, frame.edges.shape[1] - 1)
            dot = frame.gx[fy, fx] * pose.gx[ys, xs] + frame.gy[fy, fx] * pose.gy[ys, xs]
            best = np.maximum(best, dot * frame.edges[fy, fx])
    orientation = float((best >= 0.5).mean())
    return forward, reverse, orientation
