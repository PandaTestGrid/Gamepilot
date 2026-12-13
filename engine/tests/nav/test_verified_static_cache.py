"""Successful reuse needs exact measured pixels and the same canvas generation."""
import numpy as np

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.static_alignment import StaticEvidence
from gamepilot.nav.verified_static_cache import MAX_VERIFIED_GRAY_BYTES, VerifiedStaticCache, pixel_digest

from .test_static_evidence import images


def test_exact_immutable_input_reuses_full_proof_but_mutation_does_not(monkeypatch):
    old, new = images()
    new.flags.writeable = False
    canvas = Canvas()
    canvas.place(old, (0, 0))
    evidence = StaticEvidence(canvas, old, (0, 0))
    assert evidence.verify(canvas, new)
    original = evidence._verify_new
    calls = []
    monkeypatch.setattr(evidence, '_verify_new', lambda *args: calls.append(True) or original(*args))
    assert evidence.verify(canvas, new.copy())  # Mutable direct callers still execute gates.
    assert len(calls) == 1
    assert evidence.verify(canvas, new)
    assert len(calls) == 1 and evidence.last_stage == 'verified-input'
    new.flags.writeable = True
    new[:] = np.roll(new, 17, axis=0)
    new.flags.writeable = False
    assert not evidence.verify(canvas, new)
    assert len(calls) == 2


def test_canvas_revision_blocks_an_identical_previously_verified_input():
    old, new = images()
    new.flags.writeable = False
    canvas = Canvas()
    canvas.place(old, (0, 0))
    evidence = StaticEvidence(canvas, old, (0, 0))
    assert evidence.verify(canvas, new)
    canvas.place(old, (1, 0))
    assert not evidence.verify(canvas, new)
    assert evidence.last_stage == 'canvas-generation'


def test_cache_collision_uses_full_equality_and_owns_snapshot():
    cache = VerifiedStaticCache()
    image = np.zeros((100, 120), np.uint8)
    cache.remember(image, b'collision')
    image[3, 4] = 1
    assert not cache.contains(image, b'collision')
    image[3, 4] = 0
    assert cache.contains(image, b'collision')


def test_cache_has_independent_strict_byte_and_entry_caps():
    cache = VerifiedStaticCache()
    for index in range(20):
        image = np.full((1024, 1024), index, np.uint8)
        cache.remember(image, pixel_digest(image))
        assert cache.bytes <= MAX_VERIFIED_GRAY_BYTES
        assert len(cache._inputs) <= 8
    cache.remember(np.zeros((4096, 4096), np.uint8), b'oversized')
    assert cache.bytes == MAX_VERIFIED_GRAY_BYTES
