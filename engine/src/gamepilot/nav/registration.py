"""帧到累计画布的有界粗精金字塔配准；未知区域始终不参与验证。"""

from __future__ import annotations

from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass

import cv2
import numpy as np

from .canvas import Canvas
from .overlap_verification_cache import memoized_overlap
from .phase_measurement import phase_correlate

SEARCH_RATIO = 0.6
MIN_OVERLAP = 0.25
OVERLAP_THRESHOLD: ContextVar[float] = ContextVar("overlap_threshold", default=MIN_OVERLAP)
MIN_TEXTURE = 3.0
MIN_SCORE = 0.5
MATCH_THRESHOLD: ContextVar[float] = ContextVar("match_threshold", default=MIN_SCORE)
MATCH_MAX_SIDE = 640
REFINE_RADIUS = 2
MAX_CANDIDATES = 6
CANDIDATE_FLOOR = 0.3
CANDIDATE_SEPARATION = 6
SCORE_TIE = 0.05
# 每个候选的统计量最多读取约 192² 个真实像素，而非复制整帧。
VERIFY_MAX_SIDE = 192
MIN_DETAIL_SCORE = 0.3
LOCAL_TEMPLATE_MIN_SCORE = 0.75


@dataclass(frozen=True)
class Alignment:
    x: int
    y: int
    score: float
    overlap: float


def to_gray(frame: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)


def _correlation(old: np.ndarray, new: np.ndarray) -> tuple[float, float]:
    if old.size < 2:
        return 0.0, -1.0
    old = old.astype(np.float32)
    new = new.astype(np.float32)
    old -= old.mean()
    new -= new.mean()
    variance = float(np.mean(old * old))
    spread = float(np.sqrt(variance * np.mean(new * new)))
    return float(np.sqrt(variance)), float(np.mean(old * new) / spread) if spread > 1e-6 else -1.0


def _sample_score(
    window: np.ndarray, seen: np.ndarray, frame: np.ndarray, x: int, y: int,
) -> tuple[float, float]:
    """固定预算的原始像素抽样。切片为视图，只有采样后的有效像素转浮点。"""
    h, w = frame.shape
    if x < 0 or y < 0 or x + w > window.shape[1] or y + h > window.shape[0]:
        return 0.0, -1.0
    step = max(1, (max(h, w) + VERIFY_MAX_SIDE - 1) // VERIFY_MAX_SIDE)
    mask = seen[y:y + h:step, x:x + w:step]
    if np.count_nonzero(mask) < max(2, mask.size * OVERLAP_THRESHOLD.get()):
        return 0.0, -1.0
    return _correlation(window[y:y + h:step, x:x + w:step][mask], frame[::step, ::step][mask])


@memoized_overlap
def verify_overlap(
    old: np.ndarray, seen: np.ndarray, new: np.ndarray, *, allow_sparse: bool = True,
    _render_phase: bool = True, _phase_confirmed: bool = False, _phase_limit: float = .55,
) -> float | None:
    """Full-resolution, spatially distributed evidence; blank pixels cannot vote.

    A small animated region may disagree, but a header, gradient or repeated icon
    alone cannot establish a placement. Render-phase proposals must pass the same
    strict evidence test after bounded interpolation; thresholds are not relaxed.
    """
    # Use the same evidence grid for full-frame masked and adjacent-crop calls.
    rows = np.flatnonzero(seen.any(axis=1))
    cols = np.flatnonzero(seen.any(axis=0))
    if not len(rows) or not len(cols):
        return None
    region = np.s_[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
    old, seen, new = old[region], seen[region], new[region]
    # Fewer than four native rows/columns cannot supply a 2-D evidence grid.
    # np.array_split would otherwise create empty cells and indexing cell[0]
    # terminates capture. Do not let sparse fallbacks admit this thin support.
    if min(new.shape) < 4:
        return None
    votes: list[tuple[int, int, bool, float, float]] = []
    rendered_votes: list[tuple[int, int, bool, float]] = []
    grid = 8 if min(new.shape) >= 128 else 4
    for row, ys in enumerate(np.array_split(np.arange(new.shape[0]), grid)):
        for col, xs in enumerate(np.array_split(np.arange(new.shape[1]), grid)):
            region = np.s_[ys[0]:ys[-1] + 1, xs[0]:xs[-1] + 1]
            mask = seen[region]
            if np.count_nonzero(mask) < max(32, mask.size * .4):
                continue
            a, b = old[region], new[region]
            # Edges from either image exclude shared white background as evidence.
            edge = np.maximum(cv2.Laplacian(a, cv2.CV_32F).__abs__(), cv2.Laplacian(b, cv2.CV_32F).__abs__()) > 8
            valid = mask & edge
            if np.count_nonzero(valid) < max(24, mask.size * .008):
                continue
            texture, score = _correlation(a[valid], b[valid])
            if texture < MIN_TEXTURE:
                continue
            close = float(np.mean(np.abs(a[valid].astype(np.int16) - b[valid]) <= 12))
            votes.append((row, col, score >= .85 and close >= .8, score, close))
            # A nearest-integer placement leaves up to half a pixel of rendering
            # phase. Bound that residual by the local first-order image gradient,
            # rather than treating all high-contrast edges as animated content.
            # Only dense, highly correlated cells may use this alternative;
            # isolated text/icons retain the exact sparse-evidence path below.
            gx = np.abs(cv2.Sobel(a, cv2.CV_32F, 1, 0)) / 8
            gy = np.abs(cv2.Sobel(a, cv2.CV_32F, 0, 1)) / 8
            tolerance = np.minimum(48, 12 + .5 * (gx + gy))
            rendered_close = float(np.mean(np.abs(a[valid].astype(np.int16) - b[valid]) <= tolerance[valid]))
            dense = np.count_nonzero(valid) >= np.count_nonzero(mask) * .15
            rendered_votes.append((row, col, (dense or _phase_confirmed) and score >= .94 and rendered_close >= .9, rendered_close))
    good = [vote for vote in votes if vote[2]]
    if (len(good) >= grid and len(good) >= len(votes) * .8
            and len({v[0] for v in good}) >= 2 and len({v[1] for v in good}) >= 2):
        return float(np.mean([v[4] for v in votes]))
    rendered_good = [vote for vote in rendered_votes if vote[2]]
    if (len(rendered_good) >= grid and len(rendered_good) >= len(votes) * .8
            and len({v[0] for v in rendered_good}) >= 2
            and len({v[1] for v in rendered_good}) >= 2):
        return float(np.mean([v[3] for v in rendered_votes]))
    # Dense render-phase evidence can also be sparse in *space* (news glyphs).
    # Estimate one subpixel phase on the actual observed rectangle, then require
    # the original strict spatial test on phase-corrected samples. This cannot
    # rescue an off-by-one integer proposal: phase must remain within half a pixel.
    if _render_phase:
        ys, xs = np.nonzero(seen)
        if len(xs):
            box = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
            a, b, mask = old[box], new[box], seen[box]
            # Subpixel rendering can lower *uncorrected* thin-glyph NCC well
            # below .98 despite a uniquely measurable phase. Phase proposes
            # only; acceptance still requires the unchanged strict spatial
            # evidence after correction, with the same half-pixel bound.
            if mask.all() and min(a.shape) >= 32:
                shift, response = phase_correlate(a, b)
                if response >= .8 and max(abs(shift[0]), abs(shift[1])) <= _phase_limit:
                    # Also try meeting halfway, not only undoing b's phase.
                    # Undoing an already interpolated thin glyph blurs it twice
                    # against a sharp reference, so even a correct half-pixel
                    # placement can fail the unchanged strict pixel thresholds.
                    # Halfway gives both observations the same interpolation
                    # budget. Try the original direction first to preserve its
                    # established scores, then its reverse to avoid ordering bias.
                    # Symmetric resampling is only for sparse glyph evidence:
                    # applying it to dense high-frequency noise can manufacture
                    # agreement by smoothing away the disagreeing observations.
                    edge = ((np.abs(cv2.Laplacian(a, cv2.CV_32F)) > 8)
                            | (np.abs(cv2.Laplacian(b, cv2.CV_32F)) > 8))
                    fractions = (0., .5, 1.) if np.count_nonzero(edge) < edge.size * .2 else (0.,)
                    for fraction in fractions:
                        corrected_a = cv2.warpAffine(
                            a, np.float32([[1, 0, shift[0] * fraction], [0, 1, shift[1] * fraction]]),
                            (a.shape[1], a.shape[0]), borderMode=cv2.BORDER_REPLICATE,
                        ) if fraction else a
                        corrected_b = cv2.warpAffine(
                            b, np.float32([[1, 0, -shift[0] * (1 - fraction)], [0, 1, -shift[1] * (1 - fraction)]]),
                            (b.shape[1], b.shape[0]), borderMode=cv2.BORDER_REPLICATE,
                        ) if fraction != 1 else b
                        # Trim interpolation borders; never propose another phase.
                        score = verify_overlap(
                            corrected_a[2:-2, 2:-2], mask[2:-2, 2:-2], corrected_b[2:-2, 2:-2],
                            allow_sparse=allow_sparse, _render_phase=False, _phase_confirmed=True,
                        )
                        if score is not None:
                            return score
    # Sparse evidence needs *stricter* agreement, not a quota of occupied cells.
    # Include edges from BOTH observations: a fixed header cannot hide unrelated
    # body content, nor can disappearance/animation vote as shared white space.
    edge = ((np.abs(cv2.Laplacian(old, cv2.CV_32F)) > 8)
            | (np.abs(cv2.Laplacian(new, cv2.CV_32F)) > 8)) & seen
    if min(float(old[seen].std()), float(new[seen].std())) < MIN_TEXTURE:
        from .low_texture_overlap import verify_low_texture_overlap
        low_texture_score = verify_low_texture_overlap(old, seen, new)
        if low_texture_score is not None:
            return low_texture_score
    if np.count_nonzero(edge) < 48:
        return None
    a, b = old[edge], new[edge]
    texture, correlation = _correlation(a, b)
    close = float(np.mean(np.abs(a.astype(np.int16) - b) <= 12))
    if allow_sparse and texture >= MIN_TEXTURE and correlation >= .98 and close >= .97:
        return close
    # Android translucent panels can change low-frequency background luminance
    # during an otherwise consistent scroll. Independently measured native cell
    # translations, including a competing-motion veto, must prove that geometry.
    # Normalization is verification-only; committed BGR pixels remain untouched.
    # Do not introduce new votes on ordinary pixel-identical/repeated content.
    # The fallback is specifically for a substantial smooth luminance change;
    # otherwise it could turn a repeated-row alias into a second accepted peak.
    smooth_delta = np.abs(cv2.GaussianBlur(old.astype(np.float32), (0, 0), 4)
                          - cv2.GaussianBlur(new.astype(np.float32), (0, 0), 4))
    if np.mean(smooth_delta[seen] > 8) < .25:
        # Detailed moving content may occupy only part of a mostly unchanged
        # wallpaper. Its independent native verifier rejects repeated-row aliases
        # without treating smooth background disagreement as a required signal.
        from .moving_content_overlap import verify_moving_content_overlap
        return verify_moving_content_overlap(old, seen, new)
    from .photometric_overlap import verify_photometric_overlap
    score = verify_photometric_overlap(old, seen, new)
    if score is not None:
        return score
    # Content-mosaic capture allows independently changing smooth wallpaper.
    # Require native, distributed 2-D content support and reject a second textured
    # motion; this changes evidence only, never the full-frame native placement.
    from .moving_content_overlap import verify_moving_content_overlap
    return verify_moving_content_overlap(old, seen, new)


def _register_local(
    canvas: Canvas, frame_gray: np.ndarray, predicted: tuple[int, int],
    *, cancelled: Callable[[], bool] | None = None, diagnostic: dict | None = None,
    attempted: set[tuple[int, int]] | None = None,
) -> Alignment | None:
    """只读取一次累计画布；逐层回到原像素网格，最终验证精确 coverage 和真实细节。

    金字塔仅用于提案。最后一层仍以原始灰度像素进行整数位移精修，
    不把缩小后的位移直接四舍五入为结果，也不把新帧当成累计图。
    """
    if diagnostic is not None:
        diagnostic.clear()
        diagnostic.update(stage="no candidates", candidate_count=0, accepted_count=0,
                          rejected={"overlap": 0, "detail": 0, "consensus": 0})
    if cancelled is not None and cancelled():
        if diagnostic is not None:
            diagnostic["stage"] = "cancelled"
        return None
    height, width = frame_gray.shape
    margin_x = max(8, round(width * SEARCH_RATIO))
    margin_y = max(8, round(height * SEARCH_RATIO))
    left, top = predicted[0] - margin_x, predicted[1] - margin_y
    window, seen = canvas.crop(left, top, width + 2 * margin_x, height + 2 * margin_y)
    if not seen.any():
        return None
    # 保留真实 coverage；均值填充只用于粗匹配。
    filled = window.copy()
    filled[~seen] = int(window[seen].mean())
    levels = [(filled, seen, frame_gray)]
    while max(levels[-1][0].shape) > MATCH_MAX_SIDE:
        old, mask, new = levels[-1]
        # 固定 2 倍网格保持各层坐标关系（任意 resize 比例会丢失整数相位）。
        small_old = cv2.pyrDown(old)
        small_new = cv2.pyrDown(new)
        small_mask = mask[::2, ::2]
        levels.append((small_old, small_mask, small_new))
    factor = 2 ** (len(levels) - 1)
    guesses = _coarse_candidates(levels[-1][0], levels[-1][2])
    if diagnostic is not None:
        diagnostic["coarse_count"] = len(guesses)
    unique_local = _local_candidates(levels[-1][0], levels[-1][2])
    guesses.extend(unique_local)
    guesses.insert(0, (round((predicted[0] - left) / factor), round((predicted[1] - top) / factor)))
    # 每层最多十个中心、每中心25次小样本统计，不随原图面积乘候选数增长。
    for index in range(len(levels) - 1, -1, -1):
        if cancelled is not None and cancelled():
            return None
        old, mask, new = levels[index]
        refined: list[tuple[int, int]] = []
        for cx, cy in dict.fromkeys(guesses):
            best_score = -2.0
            best_point = None
            for dy in range(-REFINE_RADIUS, REFINE_RADIUS + 1):
                for dx in range(-REFINE_RADIUS, REFINE_RADIUS + 1):
                    point = (cx + dx, cy + dy)
                    _, score = _sample_score(old, mask, new, *point)
                    if score > best_score:
                        best_score, best_point = score, point
            if best_point is not None:
                refined.append(best_point)
        guesses = [(x * 2, y * 2) for x, y in refined] if index else refined
    # Coverage and detail are evaluated only for surviving native candidates;
    # allocating float/detail/integral images for the 2.2x search window makes
    # large native ROIs memory-bandwidth bound even when just one candidate wins.
    detail_frame = None
    accepted: list[Alignment] = []
    if diagnostic is not None:
        diagnostic.update(candidate_count=len(dict.fromkeys(guesses)),
                          local_count=len(unique_local), pyramid_levels=len(levels))
    for x, y in dict.fromkeys(guesses):
        if attempted is not None:
            attempted.add((x + left, y + top))
        if cancelled is not None and cancelled():
            return None
        if x < 0 or y < 0 or x + width > window.shape[1] or y + height > window.shape[0]:
            if diagnostic is not None:
                diagnostic["rejected"]["overlap"] += 1
            continue
        covered = np.count_nonzero(seen[y:y + height, x:x + width])
        overlap = float(covered) / (width * height)
        texture, score = _sample_score(window, seen, frame_gray, x, y)
        low_texture_score = None
        if overlap >= OVERLAP_THRESHOLD.get() and score >= MATCH_THRESHOLD.get() and texture < MIN_TEXTURE:
            from .low_texture_overlap import verify_low_texture_overlap
            low_texture_score = verify_low_texture_overlap(
                window[y:y + height, x:x + width], seen[y:y + height, x:x + width], frame_gray)
        if overlap < OVERLAP_THRESHOLD.get() or (texture < MIN_TEXTURE and low_texture_score is None) or score < MATCH_THRESHOLD.get():
            if diagnostic is not None:
                diagnostic["rejected"]["overlap"] += 1
            continue
        if detail_frame is None:
            detail_frame = frame_gray.astype(np.float32) - cv2.GaussianBlur(frame_gray, (0, 0), 2).astype(np.float32)
        # Include a 4-sigma halo so candidate-edge filtering uses the same
        # surrounding canvas pixels as the former whole-search-window filter.
        x0, y0 = max(0, x - 8), max(0, y - 8)
        x1, y1 = min(window.shape[1], x + width + 8), min(window.shape[0], y + height + 8)
        patch = window[y0:y1, x0:x1]
        detail = patch.astype(np.float32) - cv2.GaussianBlur(patch, (0, 0), 2).astype(np.float32)
        detail_texture, detail_score = _sample_score(detail, seen[y0:y1, x0:x1], detail_frame, x - x0, y - y0)
        locally_unique = any(np.hypot(x - ux * factor, y - uy * factor) <= 3 * factor for ux, uy in unique_local)
        # Sparse templates have their own strict raw-edge check below. Gaussian
        # detail at a coverage boundary otherwise invents edges against unknown 0.
        if (detail_texture < 0.5 or detail_score < MIN_DETAIL_SCORE) and not locally_unique and low_texture_score is None:
            if diagnostic is not None:
                diagnostic["rejected"]["detail"] += 1
            continue
        consensus = verify_overlap(
            window[y:y + height, x:x + width], seen[y:y + height, x:x + width], frame_gray,
            allow_sparse=locally_unique,
        )
        if consensus is None:
            if diagnostic is not None:
                diagnostic["rejected"]["consensus"] += 1
            continue
        accepted.append(Alignment(x + left, y + top, consensus, overlap))
    if diagnostic is not None:
        diagnostic["accepted_count"] = len(accepted)
    if not accepted:
        if diagnostic is not None and diagnostic["candidate_count"]:
            diagnostic["stage"] = next((stage for stage in ("consensus", "detail", "overlap")
                                        if diagnostic["rejected"][stage]), "no candidates")
        return None
    accepted.sort(key=lambda candidate: candidate.score, reverse=True)
    best = accepted[0]
    # Prediction is a search hint, never proof that one repeated row is correct.
    if any(abs(other.score - best.score) < .02 and _distance(other, (best.x, best.y)) > 3 for other in accepted[1:]):
        if diagnostic is not None:
            diagnostic["stage"] = "ambiguous"
        return None
    if diagnostic is not None:
        diagnostic.update(stage="accepted", position=[best.x, best.y], score=best.score, overlap=best.overlap)
    return best


def register(
    canvas: Canvas, frame_gray: np.ndarray, predicted: tuple[int, int],
    *, cancelled: Callable[[], bool] | None = None, diagnostic: dict | None = None,
) -> Alignment | None:
    attempted: set[tuple[int, int]] = set()
    # Ambiguity is evidence, not failure to find a proposal. A smaller feature-
    # seeded window must not hide a second already-verified repeated-row peak.
    evidence = diagnostic if diagnostic is not None else {}
    result = _register_local(canvas, frame_gray, predicted, cancelled=cancelled, diagnostic=evidence, attempted=attempted)
    if result is not None or evidence.get("stage") == "ambiguous" or canvas.empty or (cancelled is not None and cancelled()):
        return result
    # Prediction limits the inexpensive first attempt, not legal map movement.
    # Only failed local searches pay for a bounded, canvas-wide feature proposal.
    from .registration_proposals import feature_translations
    width, height = canvas.size
    left, top = canvas.origin
    if cancelled is not None and cancelled():
        return None
    old, seen = canvas.crop(left, top, width, height)
    proposals = feature_translations(old, seen, frame_gray)
    for source in ("features", "global-template"):
        if cancelled is not None and cancelled():
            return None
        if source == "global-template":
            # ORB can lack corners on smooth terrain or lose them when a large
            # canvas is downsampled. Templates supply proposals only: all native
            # geometry/detail/consensus and ambiguity gates below stay unchanged.
            from .global_relocalization import global_template_translations
            proposals = global_template_translations(old, seen, frame_gray, cancelled=cancelled)
        if diagnostic is not None:
            key = "feature_proposals" if source == "features" else "global_template_proposals"
            diagnostic[key] = [[x + left, y + top] for x, y in proposals]
        accepted = []
        for x, y in proposals:
            if cancelled is not None and cancelled():
                return None
            if (x + left, y + top) in attempted:
                continue  # Same native placement already failed independent validation.
            evidence: dict = {}
            candidate = _register_local(canvas, frame_gray, (x + left, y + top),
                                        cancelled=cancelled, diagnostic=evidence)
            if evidence.get("stage") == "ambiguous":
                if diagnostic is not None:
                    diagnostic.update(evidence)
                return None
            if candidate is not None:
                accepted.append((candidate, evidence))
        if not accepted:
            continue
        accepted.sort(key=lambda item: item[0].score, reverse=True)
        best, evidence = accepted[0]
        if any(abs(other.score - best.score) < .02 and _distance(other, (best.x, best.y)) > 3
               for other, _ in accepted[1:]):
            if diagnostic is not None:
                diagnostic["stage"] = "ambiguous"
            return None
        if diagnostic is not None:
            diagnostic.update(evidence, proposal_source=source)
        return best
    return None


def _prefer(candidate: Alignment, current: Alignment, predicted: tuple[int, int]) -> bool:
    if candidate.score > current.score + SCORE_TIE:
        return True
    if candidate.score < current.score - SCORE_TIE:
        return False
    return _distance(candidate, predicted) < _distance(current, predicted)


def _distance(alignment: Alignment, point: tuple[int, int]) -> float:
    return float(np.hypot(alignment.x - point[0], alignment.y - point[1]))


def _local_candidates(window: np.ndarray, frame: np.ndarray) -> list[tuple[int, int]]:
    """At most three content-region templates on the <=640px pyramid level.

    Unlike a whole-frame template, a short paragraph is not diluted by blank
    margins. Each region must have a single isolated match across the complete
    search window; prediction never resolves repeated-icon ambiguity.
    """
    edges = (np.abs(cv2.Laplacian(frame, cv2.CV_32F)) > 8).astype(np.uint8)
    joined = cv2.dilate(edges, np.ones((7, 11), np.uint8))
    count, _, stats, _ = cv2.connectedComponentsWithStats(joined)
    regions = sorted(stats[1:count], key=lambda stat: int(stat[4]), reverse=True)[:3]
    candidates = []
    for rx, ry, rw, rh, area in regions:
        if area < 24:
            continue
        x0, y0 = max(0, int(rx) - 3), max(0, int(ry) - 3)
        x1, y1 = min(frame.shape[1], int(rx + rw) + 3), min(frame.shape[0], int(ry + rh) + 3)
        template = frame[y0:y1, x0:x1]
        if float(template.std()) < MIN_TEXTURE:
            continue
        response = cv2.matchTemplate(window, template, cv2.TM_CCOEFF_NORMED)
        response = np.nan_to_num(response, nan=-1., posinf=-1., neginf=-1.)
        _, best, _, (x, y) = cv2.minMaxLoc(response)
        if best < LOCAL_TEMPLATE_MIN_SCORE:
            continue
        response[max(0, y - 4):y + 5, max(0, x - 4):x + 5] = -1.
        if cv2.minMaxLoc(response)[1] >= best - .05:
            continue
        candidates.append((x - x0, y - y0))
    return candidates


def _coarse_candidates(window: np.ndarray, frame_gray: np.ndarray) -> list[tuple[int, int]]:
    """输入已经有界的金字塔顶层，保留若干互不相邻的峰。"""
    if frame_gray.shape[0] > window.shape[0] or frame_gray.shape[1] > window.shape[1]:
        return []
    response = cv2.matchTemplate(window, frame_gray, cv2.TM_CCOEFF_NORMED)
    response = np.nan_to_num(response, nan=-1.0, posinf=-1.0, neginf=-1.0)
    peaks: list[tuple[int, int]] = []
    for _ in range(MAX_CANDIDATES):
        _, value, _, location = cv2.minMaxLoc(response)
        if value < CANDIDATE_FLOOR:
            break
        peaks.append(location)
        x, y = location
        suppress = 2
        response[max(0, y - suppress):y + suppress + 1, max(0, x - suppress):x + suppress + 1] = -1.0
    return peaks


__all__ = ["MIN_OVERLAP", "MIN_SCORE", "MIN_TEXTURE", "Alignment", "register", "to_gray"]
