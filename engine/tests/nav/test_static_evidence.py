"""Cached stationary evidence remains bound to native reference and canvas generation."""
import cv2
import numpy as np

from gamepilot.nav import static_alignment as module
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import to_gray
from gamepilot.nav.static_alignment import StaticEvidence, static_alignment


def images():
    old = cv2.GaussianBlur(np.random.default_rng(115).integers(20, 230, (192, 220, 3), np.uint8), (0, 0), .7)
    noise = np.random.default_rng(116).integers(-1, 2, old.shape, np.int16)
    new = np.clip(old.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    return old, new


def test_cached_certificate_avoids_full_search_and_duplicate_strict(monkeypatch):
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    assert cache.verify(canvas, new)
    assert cache.last_stage == 'certificate'
    neighbor_units = cache._neighbor_units
    assert len(neighbor_units) <= 8 and all(unit is None or not unit.flags.writeable for unit in neighbor_units)
    original = cache.prepared.verify
    calls = []
    monkeypatch.setattr(module.cv2, 'matchTemplate', lambda *args: (_ for _ in ()).throw(AssertionError('cached certificate must suffice')))
    monkeypatch.setattr(cache.prepared, 'verify', lambda *args, **kwargs: calls.append(True) or original(*args, **kwargs))
    monkeypatch.setattr(canvas, 'crop', lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError('same native canvas needs no second verifier')))
    assert cache.verify(canvas, new, gray=to_gray(new))
    assert len(calls) == 1 and not cache.gray.flags.writeable
    assert cache._neighbor_units is neighbor_units
    assert np.array_equal(canvas.image(), old)


def test_certificate_rejects_integer_motion_and_falls_back_for_changed_patch():
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    assert cache.verify(canvas, new)
    assert not cache.verify(canvas, np.roll(new, 1, axis=0))


def test_movement_phase_rejects_before_template_preparation_or_canvas_crop(monkeypatch):
    old, _ = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    def forbidden(*args, **kwargs):
        raise AssertionError('Moving input must not pay for static evidence preparation')
    monkeypatch.setattr(module, 'PreparedVerifier', forbidden)
    monkeypatch.setattr(module.cv2, 'matchTemplate', forbidden)
    monkeypatch.setattr(canvas, 'crop_native', forbidden)
    cache = StaticEvidence(canvas, old, (0, 0))
    assert not cache.verify(canvas, np.roll(old, 17, axis=0))
    assert cache.last_stage == 'phase' and cache.prepared is None and cache.same_canvas is None


def test_failed_certificate_still_accepts_original_unique_template_peak():
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    assert cache.verify(canvas, new)
    for point, (vector, _) in cache.certificates.items():
        cache.certificates[point] = vector, 1.0  # force the safe certificate fallback
    assert cache.verify(canvas, new)
    assert cache.last_stage == 'template'


def test_recent_template_bases_are_bounded_and_do_not_bypass_native_validation(monkeypatch):
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    assert cache.verify(canvas, new)
    for _ in range(7):
        for point, (vector, _) in cache.certificates.items():
            cache.certificates[point] = vector, 1.0
        for point, bases in cache.recent_bases.items():
            cache.recent_bases[point] = [(vector, 1.0) for vector, _ in bases]
        assert cache.verify(canvas, new)
    assert all(len(bases) <= 3 for bases in cache.recent_bases.values())
    assert sum(len(bases) for bases in cache.recent_bases.values()) > 0
    monkeypatch.setattr(module.cv2, 'matchTemplate', lambda *args: (_ for _ in ()).throw(AssertionError('accepted recent basis proves this patch')))
    assert cache.verify(canvas, new)
    monkeypatch.setattr(cache.prepared, 'verify', lambda *args, **kwargs: None)
    assert not cache.verify(canvas, new)  # cached uniqueness never replaces strict pixels


def test_distinct_canvas_preparation_matches_original_and_reuses_fixed_generation(monkeypatch):
    from gamepilot.nav.registration import verify_overlap
    old, new = images()
    canvas = Canvas()
    canvas.place(np.clip(old.astype(np.int16) + 1, 0, 255).astype(np.uint8), (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    gray, covered = canvas.crop(0, 0, old.shape[1], old.shape[0])
    expected = verify_overlap(gray, covered, to_gray(new))
    assert expected is not None and cache.verify(canvas, new)
    assert cache.same_canvas is False
    assert cache.canvas_prepared.verify(to_gray(new)) == expected
    prepared = cache.canvas_prepared
    assert not prepared._old.flags.writeable and not prepared._seen.flags.writeable
    monkeypatch.setattr(canvas, 'crop', lambda *args: (_ for _ in ()).throw(AssertionError('fixed canvas gray must be reused')))
    assert cache.verify(canvas, new) and cache.canvas_prepared is prepared
    canvas.place(old, (0, 0))
    assert not cache.verify(canvas, new)


def test_canvas_or_reference_identity_and_revision_invalidate_cached_proof():
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0))
    other = Canvas()
    other.place(np.zeros_like(old), (0, 0))
    assert not cache.verify(other, new)
    assert not static_alignment(canvas, old.copy(), new, (0, 0), evidence=cache)
    canvas.place(old, (0, 0))
    assert not cache.verify(canvas, new)
