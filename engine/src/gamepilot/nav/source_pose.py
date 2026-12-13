"""Bounded immutable source-frame pose evidence, independent of canvas commits.

Phase refines feature-proposed translations; only strict corrected pixels vote.
The estimator is pure: failed/speculative estimates never change the anchor set.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .native_phase import verify_band_phase
from .phase_measurement import phase_correlate
from .registration import OVERLAP_THRESHOLD, verify_overlap
from .registration_proposals import (
    SourceFeatures,
    extract_features,
    feature_translations,
    feature_translations_prepared,
)

# Keep the public proposal seam usable by diagnostics/tests overriding it.
_ORIGINAL_FEATURE_TRANSLATIONS = feature_translations

MAX_ANCHORS = 5
MAX_ANCHOR_BYTES = 16 * 1024 * 1024
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_PHASE = 1.05
CLUSTER_RADIUS = .25


@dataclass(frozen=True)
class SourceAnchor:
    index: int
    gray: np.ndarray
    pose: tuple[float, float]
    _features: SourceFeatures | None = field(default=None, init=False, repr=False, compare=False)

    @classmethod
    def capture(cls, index: int, gray: np.ndarray, pose: tuple[float, float]) -> SourceAnchor:
        if gray.ndim != 2 or gray.dtype != np.uint8 or not gray.size or (len(pose) != 2 or not np.isfinite(pose).all()):
            raise ValueError('invalid source anchor')
        if gray.nbytes > MAX_IMAGE_BYTES:
            raise ValueError('source anchor image budget exceeded')
        pixels = gray.copy()
        pixels.flags.writeable = False
        anchor = cls(index, pixels, pose)
        object.__setattr__(anchor, '_features', extract_features(pixels, np.ones_like(pixels, bool)))
        return anchor


@dataclass(frozen=True)
class PoseHypothesis:
    anchor_index: int
    pose: tuple[float, float]
    response: float
    score: float


@dataclass(frozen=True)
class PoseEstimate:
    status: str
    pose: tuple[float, float] | None
    anchor_ids: tuple[int, ...]
    hypotheses: tuple[PoseHypothesis, ...]


@dataclass(frozen=True)
class AnchorCommit:
    status: str
    anchors: tuple[SourceAnchor, ...]


def commit_anchor(anchors: tuple[SourceAnchor, ...], anchor: SourceAnchor) -> AnchorCommit:
    """Explicit post-placement commit; budget refusal preserves existing evidence."""
    proposed = (*tuple(item for item in anchors if item.index != anchor.index)[-(MAX_ANCHORS - 1):], anchor)
    if (anchor.gray.nbytes > MAX_IMAGE_BYTES
            or sum(item.gray.nbytes for item in proposed) > MAX_ANCHOR_BYTES):
        return AnchorCommit('budget', anchors)
    if (anchor.gray.ndim != 2 or anchor.gray.dtype != np.uint8 or not anchor.gray.size
            or (len(anchor.pose) != 2 or not np.isfinite(anchor.pose).all())):
        return AnchorCommit('invalid', anchors)
    # Constructor is public: snapshot even writable caller-owned direct inputs.
    frozen = SourceAnchor.capture(anchor.index, anchor.gray, anchor.pose)
    return AnchorCommit('committed', (*proposed[:-1], frozen))


def _verify_proposal(anchor: SourceAnchor, gray: np.ndarray, dx: int, dy: int) -> PoseHypothesis | None:
    """Whole-crop and native-band measurements independently prove strict pixels."""
    height, width = gray.shape
    for attempt in range(2):
        x0, y0 = max(0, dx), max(0, dy)
        x1, y1 = min(width, width + dx), min(height, height + dy)
        if min(x1 - x0, y1 - y0) < 32 or (x1 - x0) * (y1 - y0) < width * height * OVERLAP_THRESHOLD.get():
            break
        old = anchor.gray[y0:y1, x0:x1]
        new = gray[y0 - dy:y1 - dy, x0 - dx:x1 - dx]
        shift, response = phase_correlate(old, new)
        if not np.isfinite((*shift, response)).all() or response < .8 or max(map(abs, shift)) > MAX_PHASE:
            return None
        # Normalize a bounded measurement once, then remeasure native pixels.
        ox, oy = round(shift[0]), round(shift[1])
        if attempt == 0 and (ox or oy):
            dx, dy = dx - ox, dy - oy
            continue
        corrected = cv2.warpAffine(new, np.float32([[1, 0, -shift[0]], [0, 1, -shift[1]]]),
                                   (new.shape[1], new.shape[0]), borderMode=cv2.BORDER_REPLICATE)
        score = verify_overlap(old[2:-2, 2:-2], np.ones_like(old[2:-2, 2:-2], bool),
                               corrected[2:-2, 2:-2], _render_phase=False, _phase_confirmed=True)
        if score is not None:
            pose = (anchor.pose[0] + dx - shift[0], anchor.pose[1] + dy - shift[1])
            return PoseHypothesis(anchor.index, pose, response, score)
        break
    # Bands refine only an already bounded, high-response whole measurement.
    # Do not rescue whole-phase rejection: periodic bands can agree on an alias.
    fallback = verify_band_phase(anchor.gray, gray, dx, dy, limit=MAX_PHASE)
    if fallback is None:
        return None
    pose = (anchor.pose[0] + fallback.dx - fallback.shift[0],
            anchor.pose[1] + fallback.dy - fallback.shift[1])
    return PoseHypothesis(anchor.index, pose, fallback.response, fallback.score)


def estimate_pose(anchors: tuple[SourceAnchor, ...], gray: np.ndarray) -> PoseEstimate:
    """All distinct anchors vote independently; multiple supported clusters reject.

    One-anchor bootstrap is intentionally NOT admission. Callers must separately
    establish uniqueness with the normal canvas/adjacent registration verifier.
    """
    if gray.ndim != 2 or gray.dtype != np.uint8 or not gray.size:
        return PoseEstimate('invalid', None, (), ())
    if gray.nbytes > MAX_IMAGE_BYTES:
        return PoseEstimate('budget', None, (), ())
    hypotheses: list[PoseHypothesis] = []
    current_features = None
    prepared = []
    for anchor in anchors[-MAX_ANCHORS:]:
        if (anchor.gray.shape != gray.shape or anchor.gray.dtype != np.uint8
                or (len(anchor.pose) != 2 or not np.isfinite(anchor.pose).all())):
            continue
        if feature_translations is not _ORIGINAL_FEATURE_TRANSLATIONS:
            proposals = feature_translations(anchor.gray, np.ones_like(anchor.gray, bool), gray)
        else:
            if current_features is None:
                current_features = extract_features(gray)
            # Only capture-owned snapshots carry a cache. Public direct inputs
            # remain mutable and are extracted locally, never identity-cached.
            features = anchor._features
            if features is None:
                features = extract_features(anchor.gray, np.ones_like(anchor.gray, bool))
            proposals = feature_translations_prepared(features, current_features)
        prepared.append((anchor, proposals))
    # Sparse overlap can lack enough ORB corners on one anchor. Share only
    # candidate global locations, never verification or votes, across anchors.
    # Existing local proposals retain priority as a bounded search; on a sparse
    # anchor keep EVERY transferred alternative, not only the nearest/best one.
    global_proposals = [(anchor.pose[0] + dx, anchor.pose[1] + dy)
                        for anchor, proposals in prepared for dx, dy in proposals]
    for anchor, proposals in prepared:
        candidates = dict.fromkeys(proposals or [
            (round(x - anchor.pose[0]), round(y - anchor.pose[1]))
            for x, y in global_proposals])
        verified: list[PoseHypothesis] = []
        for dx, dy in candidates:
            hypothesis = _verify_proposal(anchor, gray, dx, dy)
            if hypothesis is not None and not any(
                    max(abs(hypothesis.pose[i] - prior.pose[i]) for i in (0, 1)) < 1e-6
                    for prior in verified):
                verified.append(hypothesis)
        hypotheses.extend(verified)
    clusters: list[list[PoseHypothesis]] = []
    for hypothesis in hypotheses:
        cluster = next((items for items in clusters if all(
            max(abs(hypothesis.pose[i] - other.pose[i]) for i in (0, 1)) <= CLUSTER_RADIUS
            for other in items)), None)
        if cluster is None:
            clusters.append([hypothesis])
        else:
            cluster.append(hypothesis)
    supported = [items for items in clusters if len({item.anchor_index for item in items}) >= 2]
    if len(supported) != 1:
        return PoseEstimate('ambiguous' if len(supported) > 1 else 'insufficient', None, (), tuple(hypotheses))
    items = supported[0]
    # One anchor must not gain extra weight from multiple equivalent proposals.
    independent = [np.median([item.pose for item in items if item.anchor_index == index], axis=0)
                   for index in sorted({item.anchor_index for item in items})]
    pose = tuple(float(value) for value in np.median(independent, axis=0))
    return PoseEstimate('unique', pose, tuple(sorted({item.anchor_index for item in items})), tuple(hypotheses))
