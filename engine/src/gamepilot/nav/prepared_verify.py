"""Exact strict-grid fast path for one immutable reference; no admission changes.

Cache derivatives on the ORIGINAL cell boundaries (OpenCV reflect borders are
not interchangeable with whole-image filtering). Any non-strict result delegates
to the ordinary verifier, retaining its render-phase and sparse evidence paths.
"""
from __future__ import annotations

import weakref

import cv2
import numpy as np

from .registration import MIN_TEXTURE, _correlation, verify_overlap


class PreparedVerifier:
    def __init__(self, old: np.ndarray, seen: np.ndarray) -> None:
        if old.ndim != 2 or old.dtype != np.uint8 or seen.shape != old.shape:
            raise ValueError('expected native gray reference and matching coverage')
        self._old = old.copy()
        self._seen = seen.astype(bool, copy=True)
        self._old.flags.writeable = self._seen.flags.writeable = False
        rows = np.flatnonzero(self._seen.any(axis=1))
        cols = np.flatnonzero(self._seen.any(axis=0))
        self._cells = []
        self._full_masks = []
        self._pair_other = None
        self._pair_matches = {}
        self._grid = 4
        if not len(rows) or not len(cols):
            return
        top, bottom, left, right = rows[0], rows[-1] + 1, cols[0], cols[-1] + 1
        h, w = bottom - top, right - left
        # Match ordinary verification: thin support is not a 2-D grid and
        # array_split would produce empty cells whose endpoints cannot be indexed.
        if min(h, w) < 4:
            return
        self._grid = 8 if min(h, w) >= 128 else 4
        for row, ys in enumerate(np.array_split(np.arange(h), self._grid)):
            for col, xs in enumerate(np.array_split(np.arange(w), self._grid)):
                region = np.s_[top + ys[0]:top + ys[-1] + 1, left + xs[0]:left + xs[-1] + 1]
                mask = self._seen[region]
                if np.count_nonzero(mask) < max(32, mask.size * .4):
                    continue
                a = self._old[region]
                edge = np.abs(cv2.Laplacian(a, cv2.CV_32F))
                edge.flags.writeable = False
                self._cells.append((row, col, region, mask, a, edge))
                self._full_masks.append(bool(np.all(mask)))

    def verify(self, new: np.ndarray, *, allow_sparse: bool = True,
               _render_phase: bool = True, _phase_confirmed: bool = False,
               _phase_limit: float = .55) -> float | None:
        if new.shape != self._old.shape or new.dtype != np.uint8:
            raise ValueError('current image must match native reference')
        score, _ = self._strict(new, None)
        if score is not None:
            return score
        return verify_overlap(self._old, self._seen, new, allow_sparse=allow_sparse,
                              _render_phase=_render_phase, _phase_confirmed=_phase_confirmed,
                              _phase_limit=_phase_limit)

    @staticmethod
    def _region_key(region):
        return tuple(value for axis in region for value in (axis.start, axis.stop))

    def _strict(self, new, edges, reuse=None):
        votes, results = [], {}
        for index, (row, col, region, mask, a, old_edge) in enumerate(self._cells):
            if reuse is not None and index in reuse:
                vote = reuse[index]
            else:
                vote = self._vote(new, region, mask, a, old_edge, edges, self._full_masks[index])
            results[index] = vote
            if vote is not None:
                votes.append((row, col, *vote))
        good = [v for v in votes if v[2]]
        if (len(good) >= self._grid and len(good) >= len(votes) * .8
                and len({v[0] for v in good}) >= 2 and len({v[1] for v in good}) >= 2):
            return float(np.mean([v[3] for v in votes])), results
        return None, results

    @staticmethod
    def _vote(new, region, mask, a, old_edge, edges, full_mask):
        b = new[region]
        key = PreparedVerifier._region_key(region)
        if edges is None:
            current_edge = np.abs(cv2.Laplacian(b, cv2.CV_32F))
        else:
            if key not in edges:
                edges[key] = np.abs(cv2.Laplacian(b, cv2.CV_32F))
            current_edge = edges[key]
        edge = np.maximum(old_edge, current_edge) > 8
        valid = edge if full_mask else mask & edge
        if np.count_nonzero(valid) < max(24, mask.size * .008):
            return None
        av, bv = a[valid], b[valid]
        texture, score = _correlation(av, bv)
        if texture < MIN_TEXTURE:
            return None
        close = float(np.mean(np.abs(av.astype(np.int16) - bv) <= 12))
        return score >= .85 and close >= .8, close

    def verify_pair(self, other: PreparedVerifier, new: np.ndarray, **options) -> tuple[float | None, float | None]:
        if new.shape != self._old.shape or new.shape != other._old.shape or new.dtype != np.uint8:
            raise ValueError('current image must match both native references')
        if self._pair_other is None or self._pair_other() is not other:
            lookup = {self._region_key(cell[2]): index for index, cell in enumerate(self._cells)}
            matches = {}
            for index, cell in enumerate(other._cells):
                source = lookup.get(self._region_key(cell[2]))
                if source is not None:
                    own = self._cells[source]
                    if np.array_equal(own[3], cell[3]) and np.array_equal(own[4], cell[4]):
                        matches[index] = source
            self._pair_other = weakref.ref(other)
            self._pair_matches = matches
        # All current pixels, derivatives and votes remain local to this call.
        edges = {}
        first, votes = self._strict(new, edges)
        reuse = {target: votes[source] for target, source in self._pair_matches.items()}
        second, _ = other._strict(new, edges, reuse)
        if first is None:
            first = verify_overlap(self._old, self._seen, new, **options)
        if second is None:
            second = verify_overlap(other._old, other._seen, new, **options)
        return first, second
