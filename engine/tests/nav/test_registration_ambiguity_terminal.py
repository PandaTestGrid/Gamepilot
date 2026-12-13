"""A feature-seeded search cannot erase verified translation ambiguity."""
from types import SimpleNamespace

import numpy as np

from gamepilot.nav import registration


def canvas():
    return SimpleNamespace(empty=False, size=(64, 64), origin=(0, 0),
                           crop=lambda *args: (np.zeros((64, 64), np.uint8), np.ones((64, 64), bool)))


def test_initial_local_ambiguity_never_runs_feature_fallback(monkeypatch):
    def ambiguous(*args, diagnostic, **kwargs):
        diagnostic.update(stage='ambiguous', accepted_count=2)
        return None
    def forbidden(*args):
        raise AssertionError('An ambiguous verified field cannot be narrowed by another proposal')
    monkeypatch.setattr(registration, '_register_local', ambiguous)
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', forbidden)
    diagnostic = {}
    assert registration.register(canvas(), np.zeros((64, 64), np.uint8), (0, 0), diagnostic=diagnostic) is None
    assert diagnostic['stage'] == 'ambiguous'
    # Safety must not depend on whether the caller asks for diagnostics.
    assert registration.register(canvas(), np.zeros((64, 64), np.uint8), (0, 0)) is None


def test_feature_local_ambiguity_cannot_be_erased_by_later_unique_seed(monkeypatch):
    calls = []
    def local(*args, diagnostic, **kwargs):
        calls.append(args[2])
        if len(calls) == 1:
            diagnostic.update(stage='consensus')
            return None
        if len(calls) == 2:
            diagnostic.update(stage='ambiguous', accepted_count=2)
            return None
        raise AssertionError('Later narrow search cannot erase observed ambiguity')
    monkeypatch.setattr(registration, '_register_local', local)
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', lambda *args: [(5, 5), (20, 20)])
    diagnostic = {}
    assert registration.register(canvas(), np.zeros((64, 64), np.uint8), (0, 0), diagnostic=diagnostic) is None
    assert diagnostic['stage'] == 'ambiguous'
    assert calls == [(0, 0), (5, 5)]
