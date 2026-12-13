"""Fixed-scale native appearance/edge matching without binary color extraction.

The polygon selects measured reference pixels; it is never a manufactured edge.
Only current native appearance and bidirectional signed edges authorize a result.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import threading
from collections import OrderedDict

import cv2
import numpy as np

from .shape_model import ShapeModel, frame_evidence, make_pose, verify_edges

MAX_SIDE = 512
MAX_CACHE_BYTES = 16 * 1024 * 1024
MAX_CACHE_ENTRIES = 4
APPEARANCE_MIN = .7
FORWARD_MIN = .8
REVERSE_MIN = .7
POLARITY_MIN = .75
AMBIGUITY_MARGIN = .04
_CACHE: OrderedDict[str, tuple[tuple, int]] = OrderedDict()
_LOCK = threading.Lock()


def _point(value, width, height):
    point = np.asarray(value, float)
    if point.shape != (2,) or not np.isfinite(point).all() or (point < 0).any() or (point > 1).any():
        raise ValueError('invalid normalized reference point')
    return point * (width - 1, height - 1)


def _prepare(sample, blur_sigma=0.):
    key = hashlib.sha256(json.dumps([sample, blur_sigma], sort_keys=True, allow_nan=False).encode()).hexdigest()
    with _LOCK:
        if key in _CACHE:
            _CACHE.move_to_end(key)
            return _CACHE[key][0]
    url = sample.get('image')
    if not isinstance(url, str) or not url.startswith('data:image/png;base64,') or len(url) > 3_000_000:
        raise ValueError('invalid bounded reference PNG')
    raw = base64.b64decode(url.split(',')[1], validate=True)
    if len(raw) < 24 or raw[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('invalid reference PNG')
    w, h = int.from_bytes(raw[16:20], 'big'), int.from_bytes(raw[20:24], 'big')
    if min(w, h) < 5 or max(w, h) > MAX_SIDE or (sample.get('width'), sample.get('height')) != (w, h):
        raise ValueError('reference dimensions exceed fixed ROI budget')
    image = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if image is None or image.shape != (h, w, 3):
        raise ValueError('invalid reference pixels')
    points = np.asarray(sample.get('polygon'), float)
    if (points.ndim != 2 or points.shape[1] != 2 or not 3 <= len(points) <= 128
            or not np.isfinite(points).all() or (points < 0).any() or (points > 1).any()):
        raise ValueError('invalid polygon')
    center, tip = (_point(sample.get(name), w, h) for name in ('center', 'tip'))
    if np.linalg.norm(tip - center) < 2:
        raise ValueError('direction landmarks too close')
    if cv2.pointPolygonTest((points * (w - 1, h - 1)).astype(np.float32), tuple(center), False) < 0:
        raise ValueError('reference center must lie inside polygon')
    support = np.zeros((h, w), np.uint8)
    cv2.fillPoly(support, [np.rint(points * (w - 1, h - 1)).astype(np.int32)], 1)
    ys, xs = np.nonzero(support)
    if len(xs) < 16:
        raise ValueError('insufficient native support')
    left, top, right, bottom = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    if max(right - left, bottom - top) > 256:
        raise ValueError('reference icon exceeds256 side')
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    if blur_sigma:
        # Blur the full measured source BEFORE cropping: no masked black border
        # and no polygon-manufactured contours become reference evidence.
        gray = cv2.GaussianBlur(gray, (5, 5), blur_sigma)
    evidence = frame_evidence(gray)
    region = np.s_[top:bottom, left:right]
    mask = support[region].astype(np.float32)
    edge = evidence.edges[region] & (mask != 0)
    if edge.sum() < 8 or gray[region][mask != 0].std() < 3:
        raise ValueError('reference lacks native appearance edges')
    model = ShapeModel(gray[region].copy(), mask, support[region].copy(), edge,
                       evidence.gx[region].copy(), evidence.gy[region].copy(),
                       center - (left, top), tip - (left, top))
    # Softened sources are refinement-only; no extra full-ROI rotation bank.
    poses = (() if blur_sigma else tuple(pose for angle in range(0, 360, 10)
                                        if (pose := make_pose(model, angle, 1.)) is not None))
    size = sum(array.nbytes for array in (model.gray, model.mask, model.polygon, model.edges, model.gx, model.gy))
    size += sum(sum(array.nbytes for array in (pose.template, pose.mask, pose.edges, pose.gx, pose.gy)) for pose in poses)
    if (not blur_sigma and not poses) or size > MAX_CACHE_BYTES:
        raise ValueError('reference pose budget')
    prepared = (w, h, model, poses)
    with _LOCK:
        _CACHE[key] = (prepared, size)
        _CACHE.move_to_end(key)
        while len(_CACHE) > MAX_CACHE_ENTRIES or sum(value[1] for value in _CACHE.values()) > MAX_CACHE_BYTES:
            _CACHE.popitem(last=False)
    return prepared


def _scores(gray, pose):
    mask, template = pose.mask, pose.template
    if any(template.shape[i] > gray.shape[i] for i in (0, 1)):
        return None
    count = float(mask.sum())
    sums = cv2.matchTemplate(gray, mask, cv2.TM_CCORR)
    squares = cv2.matchTemplate(gray * gray, mask, cv2.TM_CCORR)
    cross = cv2.matchTemplate(gray, template, cv2.TM_CCORR)
    variance = squares - sums * sums / count
    denominator = np.sqrt(np.maximum(variance, 0) * pose.energy)
    result = np.full(cross.shape, -1., np.float32)
    np.divide(cross, denominator, out=result, where=(denominator > 1e-4) & (variance > count * 4))
    return np.clip(np.nan_to_num(result, nan=-1., posinf=-1., neginf=-1.), -1, 1)


def _distance(a, b):
    return abs((a - b + 180) % 360 - 180)


def _propose(gray, poses):
    peaks = []
    for pose in poses:
        scores = _scores(gray, pose)
        if scores is None:
            continue
        for _ in range(2):
            _, score, _, (x, y) = cv2.minMaxLoc(scores)
            if score < .55:
                break
            peaks.append((float(score), pose, x, y))
            radius = max(4, round(pose.radius / 2))
            scores[max(0, y - radius):y + radius + 1, max(0, x - radius):x + radius + 1] = -1
    peaks.sort(key=lambda item: item[0], reverse=True)
    distinct = []
    for item in peaks:
        _, pose, x, y = item
        center = np.add(pose.center, (x, y))
        if any(_distance(pose.angle, other[1].angle) <= 12
               and np.linalg.norm(center - (np.add(other[1].center, (other[2], other[3])))) < 5 for other in distinct):
            continue
        distinct.append(item)
        if len(distinct) == 8:
            break
    return distinct


def _analyze(image, profile):
    if (not isinstance(image, np.ndarray) or image.dtype != np.uint8 or image.ndim != 3
            or image.shape[2] != 3 or min(image.shape[:2]) < 5 or max(image.shape[:2]) > MAX_SIDE):
        raise ValueError('expected bounded512 native BGR ROI')
    targets = [target for target in profile.get('targets', []) if target['id'] == profile.get('activeTargetId')]
    if not targets or not targets[0].get('samples'):
        return {'status': 'unconfigured', 'reason': 'reference_unconfigured', 'candidates': [], 'diagnostics': {}}
    sample = targets[0]['samples'][-1]
    width, height, model, poses = _prepare(sample)
    if image.shape[:2] != (height, width):
        raise ValueError('fixed ROI dimensions changed')
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    evidence = frame_evidence(gray)
    proposals = _propose(gray, poses)
    accepted = []
    tested = set()
    rejected = {'appearance': 0, 'edges': 0}
    best_verified = None
    def refine(active_model, variant):
        nonlocal best_verified
        for _score, seed, x, y in proposals:
            for delta in range(-5, 6):
                angle = (seed.angle + delta) % 360
                test_key = (variant, angle, x, y)
                if test_key in tested:
                    continue
                tested.add(test_key)
                pose = make_pose(active_model, angle, 1.)
                if pose is None:
                    continue
                # Refine near the same semantic center despite rotated crop bounds.
                center = np.add(seed.center, (x, y))
                px, py = np.rint(center - pose.center).astype(int)
                x0, y0 = max(0, px - 3), max(0, py - 3)
                x1, y1 = min(width, px + pose.mask.shape[1] + 3), min(height, py + pose.mask.shape[0] + 3)
                scores = _scores(gray[y0:y1, x0:x1], pose)
                if scores is None:
                    continue
                _, appearance, _, (dx, dy) = cv2.minMaxLoc(scores)
                if appearance < APPEARANCE_MIN:
                    rejected['appearance'] += 1
                    continue
                nx, ny = x0 + dx, y0 + dy
                forward, reverse, polarity = verify_edges(evidence, pose, nx, ny)
                measured = {'variant': variant, 'appearance': float(appearance), 'edgeCoverage': forward,
                            'reverseCoverage': reverse, 'edgePolarity': polarity}
                if best_verified is None or appearance > best_verified['appearance']:
                    best_verified = measured
                if forward < FORWARD_MIN or reverse < REVERSE_MIN or polarity < POLARITY_MIN:
                    rejected['edges'] += 1
                    continue
                joint = float((appearance + forward + reverse + polarity) / 4)
                accepted.append((joint, appearance, forward, reverse, polarity, pose, nx, ny))
    refine(model, 'native')
    fallback_attempted = not accepted and bool(proposals)
    if fallback_attempted:
        for sigma in (1., 1.5):
            try:
                _, _, softened, _ = _prepare(sample, sigma)
            except ValueError:
                continue
            refine(softened, f'gaussian-{sigma:g}')
    fallback_matched = fallback_attempted and bool(accepted)
    accepted.sort(key=lambda item: item[0], reverse=True)
    candidates = []
    for joint, appearance, forward, reverse, polarity, pose, x, y in accepted:
        center, tip = np.add(pose.center, (x, y)), np.add(pose.tip, (x, y))
        bearing = math.degrees(math.atan2(*(tip - center)[[0, 1]] * (1, -1))) % 360
        if any(_distance(bearing, other['angle']) <= 12 and np.linalg.norm(center - other['center']) < 5 for other in candidates):
            continue
        bx, by, bw, bh = pose.bbox
        if bx + x <= 0 or by + y <= 0 or bx + x + bw >= width or by + y + bh >= height:
            continue
        candidates.append({'sampleId': sample['id'], 'score': joint, 'angle': bearing,
                           'center': center.tolist(), 'tip': tip.tolist(), 'bbox': [int(bx + x), int(by + y), int(bw), int(bh)],
                           'appearance': appearance, 'edgeCoverage': forward, 'reverseCoverage': reverse, 'edgePolarity': polarity})
    diagnostics = {'proposalCount': len(proposals), 'acceptedPoses': len(accepted),
                   'bestProposalScore': proposals[0][0] if proposals else None,
                   'rejected': rejected, 'bestNativeEvidence': best_verified,
                   'fallbackAttempted': fallback_attempted, 'fallbackMatched': fallback_matched,
                   # Descriptive image measurements, never an inferred blur cause:
                   # different scene content also changes Laplacian variance.
                   'frameSharpness': float(cv2.Laplacian(gray, cv2.CV_32F).var()),
                   'referenceSharpness': float(cv2.Laplacian(model.gray, cv2.CV_32F).var())}
    if not candidates:
        return {'status': 'not_found', 'reason': 'appearance_mismatch', 'candidates': [], 'diagnostics': diagnostics}
    margin = candidates[0]['score'] - candidates[1]['score'] if len(candidates) > 1 else None
    diagnostics.update(bestScore=candidates[0]['score'], scoreMargin=margin)
    ambiguous = margin is not None and margin <= AMBIGUITY_MARGIN
    result = {'status': 'ambiguous' if ambiguous else 'matched',
              'reason': 'direction_ambiguous' if ambiguous else 'matched', 'candidates': candidates, 'diagnostics': diagnostics}
    if not ambiguous:
        result['selected'] = candidates[0]
    return result


def analyze(image, profile):
    return {**_analyze(image, profile), 'method': 'raw_template'}


def observe(image, profile):
    return analyze(image, profile)


def appearance_proposals(image, sample):
    """Diagnostic coarse proposals, never accepted observations."""
    _, _, _, poses = _prepare(sample)
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    return [{'angle': pose.angle, 'score': score, 'x': x, 'y': y, 'size': pose.mask.shape[0]}
            for score, pose, x, y in _propose(gray, poses)]
