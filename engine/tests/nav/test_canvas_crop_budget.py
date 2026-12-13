"""First-source grayscale crop stays exact without full-search float buffers."""
import cv2
import numpy as np

from gamepilot.nav.canvas import Canvas


def test_native_crop_matches_source_opencv_gray_without_changing_native_pixels():
    rng = np.random.default_rng(901)
    frame = rng.integers(0, 256, (300, 420, 3), np.uint8)
    canvas = Canvas()
    canvas.place(frame, (-20, -30))
    # Existing first-source pixels must remain unchanged by later observations.
    canvas.place(255 - frame, (-20, -30))
    gray, seen = canvas.crop(-100, -100, 650, 550)
    expected = np.zeros((550, 650), np.uint8)
    expected[70:370, 80:500] = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    native, _ = canvas.crop_native(-20, -30, 420, 300)
    assert np.array_equal(native, frame)
    assert gray.dtype == np.uint8
    assert np.array_equal(gray, expected)
    assert np.count_nonzero(seen) == frame.shape[0] * frame.shape[1]
