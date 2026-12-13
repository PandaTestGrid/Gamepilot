import cv2
import numpy as np

from gamepilot.nav.prepared_verify import PreparedVerifier
from gamepilot.nav.registration import verify_overlap


def test_pair_reuses_current_cells_and_matches_each_original(monkeypatch):
    rng = np.random.default_rng(23)
    old = rng.integers(0, 256, (192, 220), np.uint8)
    seen = np.ones_like(old, bool)
    first, second = PreparedVerifier(old, seen), PreparedVerifier(old.copy(), seen)
    new = np.clip(old.astype(np.int16) + 1, 0, 255).astype(np.uint8)
    expected = verify_overlap(old, seen, new)
    original = cv2.Laplacian
    calls = []
    monkeypatch.setattr(cv2, 'Laplacian', lambda *a, **k: calls.append(True) or original(*a, **k))
    assert first.verify_pair(second, new) == (expected, expected)
    assert len(calls) == len(first._cells)
    assert len(first._pair_matches) == len(first._cells)
    new[:] = 0
    assert first.verify_pair(second, new) == (verify_overlap(old, seen, new),) * 2


def test_pair_different_grid_masks_and_fallback_options_remain_independent():
    rng = np.random.default_rng(4)
    old = rng.integers(0, 256, (192, 220), np.uint8)
    seen = np.ones_like(old, bool)
    partial = seen.copy()
    partial[:100] = False
    other = np.roll(old, 1, axis=0)
    first, second = PreparedVerifier(old, seen), PreparedVerifier(other, partial)
    for new in (old, np.zeros_like(old), np.roll(old, 7, axis=1)):
        options = dict(allow_sparse=False, _render_phase=False)
        assert first.verify_pair(second, new, **options) == (
            verify_overlap(old, seen, new, **options), verify_overlap(other, partial, new, **options))
    third = PreparedVerifier(old, seen)
    first.verify_pair(third, old)
    assert first._pair_other() is third
