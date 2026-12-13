"""First-writer render provenance is verification-only and bounded."""
import cv2
import numpy as np

from gamepilot.nav.canvas_sources import MAX_SOURCES, CanvasSources
from gamepilot.nav.registration import to_gray, verify_overlap

from .test_registration_thin_text_sequence import thin_settings_page


def shifted(image, x, y):
    return cv2.warpAffine(image, np.float32([[1, 0, x], [0, 1, y]]),
                          (image.shape[1], image.shape[0]), borderMode=cv2.BORDER_REPLICATE)


def test_known_phase_sign_and_wrong_integer_are_not_self_proposed():
    raw = cv2.GaussianBlur(np.random.default_rng(2).integers(0, 256, (180, 200), np.uint8), (0, 0), 1)
    sources = CanvasSources()
    sources.commit((0, 0), (200, 180), (0., 0.))
    seen = np.ones_like(raw, bool)
    new = shifted(raw, .2, .3)
    before = new.copy()
    assert sources.verify(raw, seen, new, (0, 0), (-.2, -.3)) is not None
    assert np.array_equal(before, new)
    # Candidate integer must be derived from independently confirmed float q.
    assert sources.verify(raw, seen, new, (0, 1), (-.2, -.3)) is None
    # Use a physically correct canvas crop at the false candidate, not an
    # unclaimed boundary shortcut: both observations have full known coverage.
    scene = cv2.GaussianBlur(np.random.default_rng(18).integers(0, 256, (220, 200), np.uint8), (0, 0), 1)
    physical = CanvasSources()
    physical.commit((0, 0), (200, 220), (0., 0.))
    assert physical.verify(scene[1:181], seen, scene[:180], (0, 1), (0., 1.)) is None


def test_mixed_first_writers_keep_raw_pixels_and_use_each_known_phase():
    raw = cv2.GaussianBlur(np.random.default_rng(17).integers(0, 256, (200, 220), np.uint8), (0, 0), 1)
    old = shifted(raw, .2, .3)
    alternate = shifted(raw, -.2, -.25)
    # First frame owns upper rectangle; the next contributes only lower rows.
    old[110:] = alternate[110:]
    before = old.copy()
    sources = CanvasSources()
    sources.commit((0, 0), (220, 110), (-.2, -.3))
    sources.commit((0, 70), (220, 130), (.2, 70.25))
    assert sources.verify(old, np.ones_like(old, bool), raw, (0, 0), (0., 0.)) is not None
    assert np.array_equal(before, old)


def test_known_thin_glyph_phase_needs_symmetric_verification_not_blurrier_new():
    old = to_gray(thin_settings_page()[:570])
    dx, dy = .18856, .31769
    new = shifted(old, dx, dy)
    before_old, before_new = old.copy(), new.copy()
    one_sided = shifted(new, -dx, -dy)
    interior = np.ones_like(old, bool)
    interior[:2] = interior[-2:] = False
    interior[:, :2] = interior[:, -2:] = False
    assert verify_overlap(old, interior, one_sided, _render_phase=False, _phase_confirmed=True) is None
    sources = CanvasSources()
    sources.commit((0, 0), (632, 570), (0., 0.))
    assert sources.verify(old, np.ones_like(old, bool), new, (0, 0), (-dx, -dy)) is not None
    assert np.array_equal(old, before_old) and np.array_equal(new, before_new)


def test_unknown_first_writer_cannot_be_replaced_by_later_known_source():
    raw = np.random.default_rng(24).integers(0, 256, (160, 180), np.uint8)
    sources = CanvasSources()
    sources.commit((0, 0), (180, 160), None)
    sources.commit((0, 0), (180, 160), (0., 0.))
    seen = np.ones_like(raw, bool)
    assert sources.verify(raw, seen, shifted(raw, 0, 1), (0, 0), (0., 0.)) is None
    assert sources.verify(raw, seen, raw, (0, 0), (0., 0.)) is not None


def test_record_cap_disables_optional_verifier_instead_of_forgetting_owner():
    sources = CanvasSources()
    for index in range(MAX_SOURCES + 1):
        sources.commit((index, 0), (100, 100), (float(index), 0.))
    assert len(sources.records) == MAX_SOURCES and not sources.complete
    gray = np.zeros((100, 100), np.uint8)
    assert sources.verify(gray, np.ones_like(gray, bool), gray, (0, 0), (0., 0.)) is None
