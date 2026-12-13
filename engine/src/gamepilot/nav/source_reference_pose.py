"""Bounded second native observation for otherwise insufficient source evidence."""
from __future__ import annotations

import numpy as np

from .source_pose import MAX_IMAGE_BYTES, PoseEstimate, SourceAnchor, estimate_pose


def confirm_reference_pose(
    anchors: tuple[SourceAnchor, ...],
    last_gray: np.ndarray | None,
    last_pose: tuple[float, float] | None,
    last_index: int | None,
    gray: np.ndarray,
    evidence: PoseEstimate,
) -> PoseEstimate:
    """Add a distinct accepted reference, never infer its pose from canvas pixels.

    Only the single-hypothesis insufficient case needs this bounded second look.
    Existing ambiguity is a veto. The ordinary estimator independently verifies
    both native observations and retains all pair proposals and cluster gates.
    """
    if (evidence.status != 'insufficient' or len(evidence.hypotheses) != 1
            or last_gray is None or last_pose is None or last_index is None):
        return evidence
    if (last_gray.ndim != 2 or last_gray.dtype != np.uint8 or not last_gray.size
            or last_gray.shape != gray.shape or last_gray.nbytes > MAX_IMAGE_BYTES
            or len(last_pose) != 2 or not np.isfinite(last_pose).all()
            or any(anchor.index == last_index for anchor in anchors)):
        return evidence
    matching = [anchor for anchor in anchors if anchor.index == evidence.hypotheses[0].anchor_index]
    if len(matching) != 1:
        return evidence
    anchor = matching[0]
    # Separate IDs alone do not turn the same backing capture into two votes.
    if np.shares_memory(anchor.gray, last_gray):
        return evidence
    # A transient wrapper deliberately avoids capture/extract/copy here. The
    # estimator extracts its features locally and never mutates or retains it.
    reference = SourceAnchor(last_index, last_gray, last_pose)
    result = estimate_pose((anchor, reference), gray)
    return result if result.status in ('unique', 'ambiguous') else evidence
