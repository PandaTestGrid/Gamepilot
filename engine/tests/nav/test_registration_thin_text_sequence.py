"""Offline long native thin-text scrolling audit; no private screenshots required."""
from __future__ import annotations

import cv2
import numpy as np

from gamepilot.nav.stitcher import Outcome, Stitcher


def thin_settings_page() -> np.ndarray:
    page = np.full((2700, 632, 3), 250, np.uint8)
    for index, top in enumerate(range(12, 2680, 130)):
        cv2.putText(page, f'Network option {index:02d} / service {index * 37}', (8, top + 30),
                    cv2.FONT_HERSHEY_SIMPLEX, .8, (18, 18, 18), 1, cv2.LINE_AA)
        cv2.putText(page, f'Use device setting {index * 173} when connected', (8, top + 67),
                    cv2.FONT_HERSHEY_SIMPLEX, .53, (135, 135, 135), 1, cv2.LINE_AA)
        cv2.putText(page, 'Allow network access for applications', (8, top + 93),
                    cv2.FONT_HERSHEY_SIMPLEX, .53, (135, 135, 135), 1, cv2.LINE_AA)
        cv2.line(page, (0, top + 119), (621, top + 119), (224, 224, 224), 1)
        cv2.rectangle(page, (550, top + 25), (607, top + 56), (160, 160, 160), -1)
        cv2.circle(page, (566 if index % 2 else 590, top + 40), 12, (252, 252, 252), -1)
    return page


def rendered_crop(page: np.ndarray, top: int, index: int, mode: str) -> np.ndarray:
    image = page[top:top + 570].copy()
    if mode == 'varying-phase-jpeg':
        phases = ((0., 0.), (.12, .22), (-.18, -.24), (.2, .35), (-.12, -.33), (.05, .12))
        px, py = phases[index % len(phases)]
        image = cv2.warpAffine(image, np.float32([[1, 0, px], [0, 1, py]]), (632, 570),
                               borderMode=cv2.BORDER_REPLICATE)
        ok, encoded = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 91 + index % 4])
        assert ok
        image = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
    return image


def test_uncorrected_thin_glyph_ncc_is_not_a_phase_proposal_acceptance_gate():
    from gamepilot.nav.registration import _correlation, to_gray, verify_overlap
    page = thin_settings_page()
    old = to_gray(rendered_crop(page, 17, 1, 'varying-phase-jpeg'))[17:]
    new = to_gray(rendered_crop(page, 34, 2, 'varying-phase-jpeg'))[:-17]
    assert _correlation(old, new)[1] < .98
    phase, response = cv2.phaseCorrelate(old.astype(np.float32), new.astype(np.float32))
    assert response > .98 and max(abs(v) for v in phase) < .55
    assert verify_overlap(old, np.ones_like(old, bool), new) is not None
    stitcher = Stitcher()
    for index, top in enumerate((0, 17, 34)):
        assert stitcher.feed(rendered_crop(page, top, index, 'varying-phase-jpeg')) is Outcome.PLACED
        assert stitcher.frame_rect[:2] == (0, top)


def test_known_render_phase_sequence_never_accepts_repeated_row_alias():
    page = thin_settings_page()
    stitcher = Stitcher()
    accepted = []
    for index in range(13):
        top = index * 17
        outcome = stitcher.feed(rendered_crop(page, top, index, 'varying-phase-jpeg'))
        if outcome is Outcome.PLACED:
            accepted.append((index, top, stitcher.frame_rect[:2]))
    assert all(position == (0, top) for _, top, position in accepted), accepted


def test_long_native_thin_text_sequence_retains_exact_positions():
    page = thin_settings_page()
    stitcher = Stitcher()
    for index, top in enumerate(range(0, 2001, 40)):
        assert stitcher.feed(rendered_crop(page, top, index, 'native')) is Outcome.PLACED
        assert stitcher.frame_rect[:2] == (0, top)
