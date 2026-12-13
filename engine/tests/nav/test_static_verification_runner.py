import numpy as np

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.static_alignment import StaticEvidence

from .test_static_evidence import images


def test_runner_only_after_warm_acceptance_and_matches_serial():
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    calls = []
    def run(phase, strict):
        calls.append(True)
        return phase(), strict()
    cache = StaticEvidence(canvas, old, (0, 0), verification_runner=run)
    assert cache.verify(canvas, new) and not calls
    assert cache.verify(canvas, new) and len(calls) == 1
    assert not cache.verify(canvas, np.roll(new, 17, axis=0))


def test_runner_closed_or_invalid_phase_strict_and_generation_never_accept():
    old, new = images()
    canvas = Canvas()
    canvas.place(old, (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0), verification_runner=lambda phase, strict: None)
    assert cache.verify(canvas, new)
    assert not cache.verify(canvas, new)
    cache._verification_runner = lambda phase, strict: (((0., 0.), .79), strict())
    assert not cache.verify(canvas, new)
    cache._verification_runner = lambda phase, strict: (phase(), (None, None))
    assert not cache.verify(canvas, new)
    def mutate_after_join(phase, strict):
        result = phase(), strict()
        canvas.place(old, (0, 0))
        return result
    cache._verification_runner = mutate_after_join
    assert not cache.verify(canvas, new)


def test_mixed_warm_runner_uses_exact_pair_and_checks_both_targets(monkeypatch):
    old, new = images()
    canvas = Canvas()
    canvas.place(np.clip(old.astype(np.int16) + 1, 0, 255).astype(np.uint8), (0, 0))
    cache = StaticEvidence(canvas, old, (0, 0), verification_runner=lambda phase, strict: (phase(), strict()))
    assert cache.verify(canvas, new) and cache.same_canvas is False
    calls = []
    original = cache.prepared.verify_pair
    monkeypatch.setattr(cache.prepared, 'verify_pair', lambda *a, **k: calls.append(True) or original(*a, **k))
    assert cache.verify(canvas, new) and len(calls) == 1
    monkeypatch.setattr(cache.prepared, 'verify_pair', lambda *a, **k: (1., None))
    assert not cache.verify(canvas, new)
