"""Native BGR proof is exact, unique, provenance-gauged and ROI bounded."""
import cv2
import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.canvas_sources import CanvasSources
from gamepilot.nav.exact_native import exact_native_position
from gamepilot.nav.stitcher import Outcome, Stitcher


def test_native_crop_preserves_bgr_first_writer_and_unknown_negative_space():
    canvas = Canvas()
    image = np.random.default_rng(8).integers(0, 256, (32, 40, 3), np.uint8)
    canvas.place(image, (-7, 5))
    canvas.place(np.zeros_like(image), (-7, 5))
    native, seen = canvas.crop_native(-9, 3, 44, 36)
    assert np.array_equal(native[2:34, 2:42], image)
    assert seen.sum() == 32 * 40 and not seen[0].any()
    native[:] = 0
    assert np.array_equal(canvas.image(), image)


def test_exact_native_diagonal_skips_source_or_global_search(monkeypatch):
    scene = np.random.default_rng(7).integers(0, 256, (280, 340, 3), np.uint8)
    stitcher = Stitcher()
    assert stitcher.feed(scene[:192, :240]) is Outcome.PLACED
    def forbidden(*args, **kwargs):
        raise AssertionError('Independent full native equality is already proof')
    monkeypatch.setattr(module, 'estimate_pose', forbidden)
    monkeypatch.setattr(module, 'register', forbidden)
    assert stitcher.feed(scene[24:216, 32:272], speculative=True) is Outcome.PLACED
    assert stitcher.frame_rect[:2] == (32, 24)
    assert stitcher.last_diagnostic['exact_native_fast_path']
    assert stitcher._source_anchors[-1].pose == (32., 24.)


def test_periodic_and_same_gray_different_bgr_are_not_exact_evidence():
    tile = np.random.default_rng(9).integers(0, 256, (20, 20, 3), np.uint8)
    periodic = np.tile(tile, (8, 9, 1))
    canvas, sources = Canvas(), CanvasSources()
    canvas.place(periodic, (0, 0))
    sources.commit((0, 0), (180, 160), (0., 0.))
    assert exact_native_position(canvas, sources, periodic, periodic, (0, 0)) is None
    gray = np.random.default_rng(42).integers(30, 180, (160, 180), np.uint8)
    old = np.repeat(gray[:, :, None], 3, axis=2)
    new = old.copy()
    new[:, :, 0] += 1  # OpenCV's gray conversion rounds this contribution away.
    assert np.array_equal(cv2.cvtColor(old, cv2.COLOR_BGR2GRAY), cv2.cvtColor(new, cv2.COLOR_BGR2GRAY))
    canvas = Canvas()
    canvas.place(old, (0, 0))
    assert exact_native_position(canvas, sources, old, new, (0, 0)) is None


def test_template_float_roundoff_only_affects_proposal_not_exact_bgr_proof(monkeypatch):
    image = np.random.default_rng(61).integers(0, 256, (160, 180, 3), np.uint8)
    canvas, sources = Canvas(), CanvasSources()
    canvas.place(image, (0, 0))
    sources.commit((0, 0), (180, 160), (0., 0.))
    scores = np.zeros((121, 141), np.float32)
    scores[60, 70] = .999998
    monkeypatch.setattr(cv2, 'matchTemplate', lambda *args: scores.copy())
    assert exact_native_position(canvas, sources, image, image, (0, 0)) == (0, 0)


def test_wrong_template_proposal_cannot_override_full_native_equality(monkeypatch):
    image = np.random.default_rng(62).integers(0, 256, (160, 180, 3), np.uint8)
    canvas, sources = Canvas(), CanvasSources()
    canvas.place(image, (0, 0))
    sources.commit((0, 0), (180, 160), (0., 0.))
    scores = np.zeros((121, 141), np.float32)
    scores[61, 70] = .999998
    monkeypatch.setattr(cv2, 'matchTemplate', lambda *args: scores.copy())
    assert exact_native_position(canvas, sources, image, image, (0, 0)) is None


def test_unknown_or_nonzero_source_gauge_never_assigns_integer_float_pose():
    image = np.random.default_rng(6).integers(0, 256, (160, 180, 3), np.uint8)
    canvas = Canvas()
    canvas.place(image, (0, 0))
    for pose in (None, (.1, 0.)):
        sources = CanvasSources()
        sources.commit((0, 0), (180, 160), pose)
        assert exact_native_position(canvas, sources, image, image, (0, 0)) is None
