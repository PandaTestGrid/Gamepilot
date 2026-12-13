"""Odd thumbnail DFT dimensions cannot turn static codec noise into motion."""
import cv2
import numpy as np

from gamepilot.nav.phase_measurement import phase_correlate
from gamepilot.nav.scan_frame_buffer import ScanFrame
from gamepilot.nav.scan_keyframes import _thumbnail, candidate_offset


def test_odd_thumbnail_zero_motion_has_zero_phase_and_no_retention_proposal():
    image = np.random.default_rng(51).integers(20, 230, (960, 448, 3), np.uint8)
    thumb = _thumbnail(image)
    assert thumb.shape == (96, 45)
    assert cv2.getOptimalDFTSize(thumb.shape[1]) % 2 == 1
    shift, response = phase_correlate(thumb, thumb)
    assert max(map(abs, shift)) < .001 and response > .99
    frames = tuple(ScanFrame(i, 0., image.shape[:2], image.copy()) for i in range(3))
    assert candidate_offset(frames, reference=image) == 0


def test_static_codec_noise_is_not_a_false_horizontal_straight_prefix():
    image = cv2.GaussianBlur(np.random.default_rng(52).integers(20, 230, (960, 448, 3), np.uint8), (0, 0), .7)
    frames = []
    for index, quality in enumerate((91, 94, 89)):
        _, encoded = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, quality])
        noisy = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        frames.append(ScanFrame(index, 0., image.shape[:2], noisy))
    assert not np.array_equal(frames[0].crop, frames[1].crop)
    assert candidate_offset(tuple(frames), reference=image) == 0
