"""Global templates propose only after local/feature failure; native gates decide."""
import cv2
import numpy as np
import pytest

from gamepilot.nav import registration as module
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.registration import register, to_gray


def terrain():
    image = np.random.default_rng(823).integers(0, 256, (220, 1500, 3), np.uint8)
    return cv2.GaussianBlur(image, (9, 9), 2.)


def canvas_with(image):
    canvas = Canvas()
    canvas.seed(image, np.ones(image.shape[:2], bool))
    return canvas


def test_no_feature_proposals_relocalizes_with_strict_native_verification(monkeypatch):
    image = terrain()
    canvas = canvas_with(image)
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', lambda *args: [])
    diagnostic = {}
    candidate = register(canvas, to_gray(image[:, 75:335]), (1100, 0), diagnostic=diagnostic)
    assert candidate is not None
    assert (candidate.x, candidate.y) == (75, 0)
    assert candidate.overlap == 1.
    assert diagnostic['feature_proposals'] == []
    assert diagnostic['global_template_proposals']
    assert diagnostic['proposal_source'] == 'global-template'


def test_repeated_known_regions_remain_ambiguous(monkeypatch):
    image = terrain()
    image[:, 750:1010] = image[:, 75:335]
    canvas = canvas_with(image)
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', lambda *args: [])
    diagnostic = {}
    assert register(canvas, to_gray(image[:, 75:335]), (1200, 0), diagnostic=diagnostic) is None
    assert diagnostic['stage'] == 'ambiguous'


def test_cancelled_does_not_enter_global_fallback(monkeypatch):
    image = terrain()
    canvas = canvas_with(image)
    def forbidden(*args, **kwargs):
        pytest.fail('Cancelled registration must not request global proposals')
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', forbidden)
    assert register(canvas, to_gray(image[:, 75:335]), (1100, 0), cancelled=lambda: True) is None


def test_local_ambiguity_does_not_enter_global_fallback(monkeypatch):
    image = terrain()
    def ambiguous(*args, diagnostic, **kwargs):
        diagnostic.update(stage='ambiguous')
        return None
    def forbidden(*args, **kwargs):
        pytest.fail('A smaller fallback must not erase local ambiguity')
    monkeypatch.setattr(module, '_register_local', ambiguous)
    monkeypatch.setattr('gamepilot.nav.registration_proposals.feature_translations', forbidden)
    assert register(canvas_with(image), to_gray(image[:, 75:335]), (1100, 0)) is None
