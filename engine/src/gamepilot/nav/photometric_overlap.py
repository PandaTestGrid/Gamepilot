"""Conservative translation evidence under slowly varying additive illumination.

This is a verifier, not a registration search: arrays already share candidate
integer coordinates. Independent full-resolution ECC measurements must agree
within half a pixel. Low-frequency removal never substitutes for pixel detail.
"""

from __future__ import annotations

import cv2
import numpy as np

_MAX_PHASE = .55


def _detail(image: np.ndarray) -> np.ndarray:
    image = image.astype(np.float32)
    return image - cv2.GaussianBlur(image, (0, 0), 4)


def _unique(detail: np.ndarray) -> bool:
    """Reject locally periodic detail rather than trusting ECC's initial basin."""
    margin = min(16, min(detail.shape) // 4)
    template = detail[margin:-margin, margin:-margin]
    response = cv2.matchTemplate(detail, template, cv2.TM_CCOEFF_NORMED)
    response[margin - 2:margin + 3, margin - 2:margin + 3] = -1
    return float(response.max()) < .985


def verify_photometric_overlap(
    old: np.ndarray, seen: np.ndarray, new: np.ndarray,
) -> float | None:
    """Verify SAME-coordinate grayscale overlap; return confidence or ``None``.

    Smooth additive background/brightness changes are ignored, not arbitrary
    contrast changes, blur, scale or motion. Unknown pixels cannot contribute.
    A missing or ambiguous spatial measurement fails closed. No image is resized
    and no smoothed image is used as final detail evidence.
    """
    if (old.ndim != 2 or old.shape != new.shape or old.shape != seen.shape
            or min(old.shape) < 48 or not np.isfinite(old).all()
            or not np.isfinite(new).all()):
        return None
    ys, xs = np.nonzero(seen)
    if not len(xs):
        return None
    region = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    old, new, seen = old[region], new[region], seen[region].astype(bool)
    if min(old.shape) < 48:
        return None
    # Erode observed support BEFORE any filtering: unseen black pixels must not
    # create edges, nor may ECC interpolate across holes in the known canvas.
    support = cv2.erode(seen.astype(np.uint8), np.ones((27, 27), np.uint8)).astype(bool)
    a, b = _detail(old), _detail(new)
    grid = max(2, min(8, min(old.shape) // 64))
    votes: list[tuple[int, int, float, float, float]] = []
    eligible = 0
    for row, yy in enumerate(np.array_split(np.arange(old.shape[0]), grid)):
        for col, xx in enumerate(np.array_split(np.arange(old.shape[1]), grid)):
            # Fixed per-cell compute budget, while preserving native pixels and
            # independent measurements throughout the overlap rectangle.
            cy, cx = int(yy[len(yy) // 2]), int(xx[len(xx) // 2])
            ry, rx = min(64, len(yy) // 2), min(64, len(xx) // 2)
            box = np.s_[cy - ry:cy + ry, cx - rx:cx + rx]
            mask = support[box]
            if mask.size < 32 * 32 or not mask.all():
                continue
            aa, bb = np.ascontiguousarray(a[box]), np.ascontiguousarray(b[box])
            edge_a = np.abs(cv2.Laplacian(old[box].astype(np.float32), cv2.CV_32F))
            edge_b = np.abs(cv2.Laplacian(new[box].astype(np.float32), cv2.CV_32F))
            detail = np.maximum(edge_a, edge_b) > 8
            if np.count_nonzero(detail) < max(32, detail.size * .015):
                continue
            if min(float(aa.std()), float(bb.std())) < 2:
                continue
            # An aperture edge cannot independently measure two coordinates.
            structure = cv2.cornerMinEigenVal(aa, 3)
            if float(structure.max()) < 2:
                continue
            # A tiny corner on a long straight panel border is not a reliable
            # two-axis displacement measurement. ECC can slide along that edge
            # with near-perfect correlation and falsely veto a horizontal pan.
            gx = cv2.Sobel(aa, cv2.CV_32F, 1, 0)
            gy = cv2.Sobel(aa, cv2.CV_32F, 0, 1)
            tensor = np.array([[np.mean(gx * gx), np.mean(gx * gy)],
                               [np.mean(gx * gy), np.mean(gy * gy)]])
            eigenvalues = np.linalg.eigvalsh(tensor)
            if eigenvalues[0] < .02 * max(eigenvalues[1], 1e-6):
                continue
            if not _unique(aa) or not _unique(bb):
                continue
            eligible += 1
            warp = np.eye(2, 3, dtype=np.float32)
            try:
                correlation, warp = cv2.findTransformECC(
                    aa, bb, warp, cv2.MOTION_TRANSLATION,
                    (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 30, 1e-4),
                    None, 5,
                )
            except cv2.error:
                continue
            dx, dy = float(warp[0, 2]), float(warp[1, 2])
            # A trustworthy competing local displacement vetoes the candidate,
            # even if its area is too small to change the majority score.
            if correlation >= .97 and max(abs(dx), abs(dy)) > _MAX_PHASE:
                return None
            if correlation < .97 or max(abs(dx), abs(dy)) > _MAX_PHASE:
                continue
            # Resample one side only, never meet halfway or blur both images:
            # doing so can manufacture agreement between unrelated sharp pixels.
            aligned = cv2.warpAffine(
                aa, warp, (bb.shape[1], bb.shape[0]),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_REFLECT101,
            )
            core = np.s_[3:-3, 3:-3]
            av, bv = aligned[core], bb[core]
            # Interpolation loses high frequencies. Bound that loss tightly and
            # compare the original Laplacian energies to reject blurred copies.
            aligned_energy = np.abs(cv2.Laplacian(aligned, cv2.CV_32F))[core].mean()
            energy_ratio = float(edge_b[core].mean() / max(aligned_energy, 1e-6))
            if not .75 <= energy_ratio <= 1.35:
                continue
            normalized = float(np.sqrt(np.mean((av - bv) ** 2)) / max(av.std(), bv.std(), 1))
            if normalized <= .25:
                votes.append((row, col, dx, dy, 1 - normalized))
    if (eligible < max(8, grid * 2) or len(votes) < eligible * .8
            or len({v[0] for v in votes}) < min(3, grid)
            or len({v[1] for v in votes}) < min(3, grid)):
        return None
    shifts = np.asarray([[v[2], v[3]] for v in votes])
    center = np.median(shifts, axis=0)
    if np.max(np.abs(shifts - center)) > .22:
        return None
    return float(np.mean([v[4] for v in votes]))
