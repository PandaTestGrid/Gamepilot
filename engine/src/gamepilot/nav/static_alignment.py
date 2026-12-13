"""Strict zero-motion evidence; cached proposals never replace native validation."""
from __future__ import annotations

import cv2
import numpy as np

from .canvas import Canvas
from .phase_measurement import phase_correlate
from .prepared_verify import PreparedVerifier
from .registration import to_gray
from .verified_static_cache import VerifiedStaticCache, pixel_digest

_LOCATIONS = ((.5, .5), (.25, .25), (.75, .25), (.25, .75), (.75, .75),
              (.5, .25), (.5, .75), (.25, .5), (.75, .5))


def _unit(patch: np.ndarray) -> np.ndarray | None:
    centered = patch.astype(np.float64).ravel()
    centered -= np.mean(centered)
    norm = np.linalg.norm(centered)
    return None if norm == 0 else centered / norm


class StaticEvidence:
    """One placement-generation cache, owned by the single stitching consumer."""
    def __init__(self, canvas: Canvas, previous: np.ndarray, position: tuple[int, int], *, verification_runner=None) -> None:
        self.canvas = canvas
        self.revision = canvas.revision
        self.previous = previous
        self.position = position
        self.gray = to_gray(previous)
        self.gray.flags.writeable = False
        self.prepared: PreparedVerifier | None = None
        height, width = self.gray.shape
        self.size = min(40, height // 3, width // 3)
        self.certificates: dict[tuple[int, int, int], tuple[np.ndarray, float]] = {}
        self.recent_bases: dict[tuple[int, int, int], list[tuple[np.ndarray, float]]] = {}
        self.preferred: tuple[int, float, float] | None = None
        self._neighbor_point: tuple[int, int, int] | None = None
        self._neighbor_units: tuple[np.ndarray | None, ...] = ()
        self.same_canvas: bool | None = None
        self.canvas_prepared: PreparedVerifier | None = None
        self.canvas_legal: bool | None = None
        self.last_stage = 'unmeasured'
        self._verification_runner = verification_runner
        self._warm_verified = False
        self._verified_inputs = VerifiedStaticCache()

    def _unique(self, new: np.ndarray) -> bool:
        height, width = new.shape
        if self.size < 8:
            return False
        locations = tuple((size, fy, fx) for size in dict.fromkeys((self.size, min(120, height // 3, width // 3)))
                          for fy, fx in _LOCATIONS)
        if self.preferred is not None:
            locations = (self.preferred, *(point for point in locations if point != self.preferred))
        for size, fy, fx in locations:
            left, top = int((width - size) * fx), int((height - size) * fy)
            patch = new[top:top + size, left:left + size]
            if np.std(patch) < 3:
                continue
            point = size, left, top
            old_patch = self.gray[top:top + size, left:left + size]
            if point not in self.certificates and np.std(old_patch) >= 3:
                vector = _unit(old_patch)
                scores = cv2.matchTemplate(self.gray, old_patch, cv2.TM_CCOEFF_NORMED)
                scores[max(0, top - 1):top + 2, max(0, left - 1):left + 2] = -1
                # Conservative allowance for floating-point template arithmetic.
                self.certificates[point] = vector, min(1., float(np.max(scores)) + 1e-5)
            certificate = self.certificates.get(point)
            if certificate is not None:
                vector, runnerup = certificate
                current = _unit(patch)
                if current is not None:
                    zero = float(current @ vector)
                    bases = ((vector, runnerup), *self.recent_bases.get(point, ()))
                    bound = min(upper + float(np.linalg.norm(current - basis)) for basis, upper in bases)
                    if zero >= .99 and zero > bound + .001 + 1e-5:
                        if self._neighbor_point != point:
                            units = []
                            for oy in (-1, 0, 1):
                                for ox in (-1, 0, 1):
                                    if not (ox or oy) or not (0 <= top + oy <= height - size and
                                                            0 <= left + ox <= width - size):
                                        continue
                                    neighbor = _unit(self.gray[top + oy:top + oy + size,
                                                              left + ox:left + ox + size])
                                    if neighbor is not None:
                                        neighbor.flags.writeable = False
                                    units.append(neighbor)
                            self._neighbor_units = tuple(units)
                            self._neighbor_point = point
                        neighbors = [-1. if neighbor is None else float(current @ neighbor)
                                     for neighbor in self._neighbor_units]
                        if not neighbors or zero > max(neighbors) + 1e-5:
                            self.preferred = size, fy, fx
                            self.last_stage = 'certificate'
                            return True
            # A failed certificate is not rejection: retain the original full
            # template proposal and its exact same peak/uniqueness thresholds.
            scores = cv2.matchTemplate(self.gray, patch, cv2.TM_CCOEFF_NORMED)
            _, score, _, peak = cv2.minMaxLoc(scores)
            if score < .99 or peak != (left, top):
                continue
            scores[max(0, top - 1):top + 2, max(0, left - 1):left + 2] = -1
            if np.max(scores) < score - .001:
                current = _unit(patch)
                if current is not None:
                    current.flags.writeable = False
                    bases = self.recent_bases.setdefault(point, [])
                    bases.append((current, min(1., float(np.max(scores)) + 1e-5)))
                    del bases[:-3]
                self.preferred = size, fy, fx
                self.last_stage = 'template'
                return True
        return False

    def verify(self, canvas: Canvas, current: np.ndarray, *, gray: np.ndarray | None = None) -> bool:
        if canvas is not self.canvas or canvas.revision != self.revision:
            self.last_stage = 'canvas-generation'
            return False
        if current.shape != self.previous.shape:
            self.last_stage = 'shape'
            return False
        new = to_gray(current) if gray is None else gray
        # Production queue crops are immutable; direct mutable callers retain
        # the original verification lifecycle (including injected runners).
        reusable = not current.flags.writeable
        digest = pixel_digest(new) if reusable else b''
        if reusable and self._verified_inputs.contains(new, digest):
            self.last_stage = 'verified-input'
            return True
        accepted = self._verify_new(canvas, new)
        if accepted and reusable:
            self._verified_inputs.remember(new, digest)
        return accepted

    def _verify_new(self, canvas: Canvas, new: np.ndarray) -> bool:
        # Every distinct measured input retains the original full set of gates.
        if self._warm_verified and self._verification_runner is not None:
            self.last_stage = 'proposal'
            if not self._unique(new):
                return False
            new.flags.writeable = False
            result = self._verification_runner(lambda: phase_correlate(self.gray, new),
                                               lambda: self._strict_scores(new))
            if result is None:
                self.last_stage = 'verification-cancelled'
                return False
            (shift, response), scores = result
            return self._accept_scores(canvas, shift, response, scores)
        shift, response = phase_correlate(self.gray, new)
        if (not np.isfinite((*shift, response)).all() or response < .8
                or max(map(abs, shift)) > .55 or any(round(value) for value in shift)):
            self.last_stage = 'phase'
            return False
        self.last_stage = 'proposal'
        if not self._unique(new):
            return False
        if self.prepared is None:
            self.prepared = PreparedVerifier(self.gray, np.ones_like(self.gray, bool))
        if self.same_canvas is None:
            height, width = new.shape
            native, covered = canvas.crop_native(*self.position, width, height)
            self.same_canvas = bool(np.all(covered) and np.array_equal(native, self.previous))
        if self.prepared.verify(new) is None:
            self.last_stage = 'reference-strict'
            return False
        if self.same_canvas:
            self._warm_verified = True
            return True
        if self.canvas_legal is None:
            height, width = new.shape
            reference, covered = canvas.crop(*self.position, width, height)
            self.canvas_legal = bool(np.mean(covered) >= .25 and np.std(reference[covered]) >= 3)
            if self.canvas_legal:
                self.canvas_prepared = PreparedVerifier(reference, covered)
        if not self.canvas_legal:
            self.last_stage = 'canvas-geometry'
            return False
        self.last_stage = 'canvas-strict'
        accepted = self.canvas_prepared.verify(new) is not None
        self._warm_verified = accepted
        return accepted

    def _strict_scores(self, new):
        if self.same_canvas:
            return self.prepared.verify(new), None
        return self.prepared.verify_pair(self.canvas_prepared, new)

    def _accept_scores(self, canvas, shift, response, scores):
        if canvas is not self.canvas or canvas.revision != self.revision:
            self.last_stage = 'canvas-generation'
            return False
        if (not np.isfinite((*shift, response)).all() or response < .8
                or max(map(abs, shift)) > .55 or any(round(value) for value in shift)):
            self.last_stage = 'phase'
            return False
        if scores[0] is None:
            self.last_stage = 'reference-strict'
            return False
        if not self.same_canvas and scores[1] is None:
            self.last_stage = 'canvas-strict'
            return False
        return True


def static_alignment(canvas: Canvas, previous: np.ndarray, current: np.ndarray,
                     position: tuple[int, int], *, evidence: StaticEvidence | None = None,
                     gray: np.ndarray | None = None) -> bool:
    cache = evidence if evidence is not None else StaticEvidence(canvas, previous, position)
    if cache.previous is not previous or cache.position != position:
        return False
    return cache.verify(canvas, current, gray=gray)
