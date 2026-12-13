"""Native moving-content evidence over an explicitly expendable smooth backdrop."""

from __future__ import annotations

import cv2
import numpy as np


def _contradictory_patch(a: np.ndarray, b: np.ndarray, x: int, y: int, shift: np.ndarray) -> bool:
    aa = a[y - 18:y + 19, x - 18:x + 19].astype(np.float32)
    bb = b[y - 18:y + 19, x - 18:x + 19].astype(np.float32)
    aa -= cv2.GaussianBlur(aa, (0, 0), 4)
    bb -= cv2.GaussianBlur(bb, (0, 0), 4)
    gx, gy = cv2.Sobel(aa, cv2.CV_32F, 1, 0), cv2.Sobel(aa, cv2.CV_32F, 0, 1)
    eig = np.linalg.eigvalsh([[np.mean(gx * gx), np.mean(gx * gy)],
                             [np.mean(gx * gy), np.mean(gy * gy)]])
    if eig[0] < .02 * max(eig[1], 1e-6):
        return False
    try:
        corr, transform = cv2.findTransformECC(
            aa, bb, np.float32([[1, 0, shift[0]], [0, 1, shift[1]]]),
            cv2.MOTION_TRANSLATION, (3, 30, 1e-4), None, 5,
        )
    except cv2.error:
        return False
    measured = transform[:, 2]
    return bool(corr >= .98 and np.max(np.abs(measured)) > .55
                and np.max(np.abs(measured - shift)) < .5)


def verify_moving_content_overlap(
    old: np.ndarray, seen: np.ndarray, new: np.ndarray,
) -> float | None:
    """Verify an already integer-aligned candidate, never propose a placement.

    Smooth backdrop disagreement is permitted by the content-mosaic contract.
    Independently textured contradictory regions still veto. Native SIFT patches
    must establish distributed, unique, unscaled detail within half a pixel.
    """
    if (old.ndim != 2 or old.shape != new.shape or old.shape != seen.shape
            or min(old.shape) < 96 or old.size > 1_000_000):
        return None
    mask = cv2.erode(seen.astype(np.uint8), np.ones((35, 35), np.uint8))
    if np.count_nonzero(mask) < 96 * 96:
        return None
    a = np.clip(old, 0, 255).astype(np.uint8)
    b = np.clip(new, 0, 255).astype(np.uint8)
    # Smooth wallpaper may disagree; dense high-frequency sensor texture may
    # not silently disappear through compression while surviving icons vote.
    # Measure this on low-curvature regions from BOTH observations, excluding
    # actual object boundaries, and require substantial unsupported detail loss.
    flat = ((np.abs(cv2.Laplacian(cv2.GaussianBlur(a, (0, 0), 2), cv2.CV_32F)) < 2)
            & (np.abs(cv2.Laplacian(cv2.GaussianBlur(b, (0, 0), 2), cv2.CV_32F)) < 2)
            & mask.astype(bool))
    if np.count_nonzero(flat) > a.size * .25:
        noise_a = np.abs(a.astype(np.float32) - cv2.GaussianBlur(a.astype(np.float32), (0, 0), 1))
        noise_b = np.abs(b.astype(np.float32) - cv2.GaussianBlur(b.astype(np.float32), (0, 0), 1))
        level_a, level_b = float(np.median(noise_a[flat])), float(np.median(noise_b[flat]))
        if max(level_a, level_b) > 2.5 and min(level_a, level_b) < max(level_a, level_b) * .8:
            return None
    detector = cv2.SIFT_create(nfeatures=1000, contrastThreshold=.025)
    ka, da = detector.detectAndCompute(a, mask)
    kb, db = detector.detectAndCompute(b, mask)
    if da is None or db is None:
        return None
    matcher = cv2.BFMatcher()
    pairs = matcher.knnMatch(da, db, k=2)
    reverse = matcher.knnMatch(db, da, k=2)
    mutual = {m.queryIdx: m.trainIdx for pair in reverse if len(pair) == 2
              for m, n in [pair] if m.distance < .65 * n.distance}
    matches = [m for pair in pairs if len(pair) == 2 for m, n in [pair]
               if m.distance < .65 * n.distance and mutual.get(m.trainIdx) == m.queryIdx]
    if len(matches) < 16:
        return None
    source = np.float32([ka[m.queryIdx].pt for m in matches])
    target = np.float32([kb[m.trainIdx].pt for m in matches])
    delta = target - source
    # Every confidently matched two-dimensional feature is independent evidence:
    # a small detailed fixed layer must not disappear behind majority voting.
    near = np.max(np.abs(delta), axis=1) <= .75
    if np.count_nonzero(near) < 16:
        return None
    contradictory = delta[~near]
    checked: set[tuple[int, int]] = set()
    if len(contradictory) >= 6:
        for shift in contradictory:
            cluster = np.max(np.abs(contradictory - shift), axis=1) < .5
            if np.count_nonzero(cluster) < 6:
                continue
            # Descriptor localization can drift on anti-aliased glyphs. Prove
            # a conflicting displacement on native pixels before it may veto.
            for cx, cy in source[~near][cluster]:
                x, y = round(float(cx)), round(float(cy))
                cell = (x // 32, y // 32)
                if cell in checked or min(x, y, a.shape[1] - x - 1, a.shape[0] - y - 1) < 20:
                    continue
                checked.add(cell)
                if _contradictory_patch(a, b, x, y, shift):
                    return None
    selected = [m for m, keep in zip(matches, near, strict=True) if keep]
    # Do not let apparent scale turn into an arbitrary quota of near-center votes.
    matrix, inliers = cv2.estimateAffinePartial2D(
        source, target, method=cv2.RANSAC, ransacReprojThreshold=.5, maxIters=500,
    )
    if matrix is None or inliers is None or inliers.mean() < .8:
        return None
    if abs(float(np.hypot(matrix[0, 0], matrix[1, 0])) - 1) > .0015:
        return None
    af = a.astype(np.float32)
    bf = b.astype(np.float32)
    af -= cv2.GaussianBlur(af, (0, 0), 4)
    bf -= cv2.GaussianBlur(bf, (0, 0), 4)
    votes: list[tuple[float, float, float, float, float]] = []
    occupied: set[tuple[int, int]] = set()
    h, w = a.shape
    for match in selected:
        x, y = map(round, ka[match.queryIdx].pt)
        cell = (y // 48, x // 48)
        if cell in occupied or min(x, y, w - x - 1, h - y - 1) < 20:
            continue
        occupied.add(cell)
        aa = np.ascontiguousarray(af[y - 18:y + 19, x - 18:x + 19])
        bb = np.ascontiguousarray(bf[y - 18:y + 19, x - 18:x + 19])
        # Native structure tensor rules out the aperture problem on panel edges.
        gx, gy = cv2.Sobel(aa, cv2.CV_32F, 1, 0), cv2.Sobel(aa, cv2.CV_32F, 0, 1)
        eig = np.linalg.eigvalsh([[np.mean(gx * gx), np.mean(gx * gy)],
                                 [np.mean(gx * gy), np.mean(gy * gy)]])
        if eig[0] < .02 * max(eig[1], 1e-6):
            continue
        try:
            correlation, warp = cv2.findTransformECC(
                aa, bb, np.eye(2, 3, dtype=np.float32), cv2.MOTION_TRANSLATION,
                (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 30, 1e-4), None, 5,
            )
        except cv2.error:
            continue
        dx, dy = map(float, warp[:, 2])
        if correlation < .98:
            continue
        if max(abs(dx), abs(dy)) > .55:
            return None
        aligned = cv2.warpAffine(aa, warp, (37, 37), borderMode=cv2.BORDER_REFLECT101)
        core = np.s_[4:-4, 4:-4]
        residual = float(np.sqrt(np.mean((aligned[core] - bb[core]) ** 2))
                         / max(aligned[core].std(), bb[core].std(), 1))
        if residual > .25:
            continue
        votes.append((x, y, dx, dy, 1 - residual))
    if len(votes) < 6:
        return None
    points = np.asarray(votes)
    # Sparse maps can place several independent landmarks along one row. They
    # cannot satisfy a tall rectangular support quota; require three separated
    # native patch groups instead, never many keypoints on a single icon.
    groups: list[np.ndarray] = []
    for point in points:
        if all(np.linalg.norm(point[:2] - center[:2]) >= 64 for center in groups):
            groups.append(point)
    span = np.ptp(points[:, :2], axis=0)
    sparse_row = (len(groups) >= 3 and max(span) >= 192 and min(span) >= 24
                  and float(points[:, 4].min()) >= .95
                  and np.max(np.abs(points[:, 2:4])) <= .18)
    # Blank margins cannot supply features. Measure distribution against ALL
    # confidently matched content (including contradictory matches), not ROI width.
    # Keep a native minimum span so a single small icon cannot establish motion.
    support_span = np.ptp(source, axis=0)
    if not sparse_row and (len(votes) < 8
            or np.ptp(points[:, 0]) < max(96, support_span[0] * .5)
            or np.ptp(points[:, 1]) < max(96, support_span[1] * .35)):
        return None
    # Three separated content clusters are necessary, not repeated keypoints on
    # one icon; native patch centers must occupy at least three large regions.
    objects = {(int(x // max(w / 4, 1)), int(y // max(h / 4, 1))) for x, y in points[:, :2]}
    if len(objects) < 3:
        return None
    if np.max(np.abs(points[:, 2:4] - np.median(points[:, 2:4], axis=0))) > .18:
        return None
    return float(points[:, 4].mean())
