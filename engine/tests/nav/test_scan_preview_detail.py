"""Live preview retains small capture detail without touching native stitched pixels."""
import base64

import cv2
import numpy as np

from gamepilot.nav import store
from gamepilot.nav.canvas import Canvas
from gamepilot.nav.scan import PREVIEW_MAX_SIDE


def test_live_preview_keeps_1920_source_pixels_lossless():
    image = np.random.default_rng(19).integers(0, 256, (360, 1920, 3), dtype=np.uint8)
    url, width, height = store.preview_data_url(image, max_side=PREVIEW_MAX_SIDE)
    decoded = cv2.imdecode(np.frombuffer(base64.b64decode(url.split(',')[1]), dtype=np.uint8), cv2.IMREAD_COLOR)
    assert (width, height) == (1920, 360)
    np.testing.assert_array_equal(decoded, image)


def test_preview_is_bounded_and_does_not_resample_native_canvas():
    image = np.random.default_rng(20).integers(0, 256, (200, 3200, 3), dtype=np.uint8)
    canvas = Canvas()
    canvas.place(image, (0, 0))
    native = canvas.image()
    _, width, height = store.preview_data_url(native, max_side=PREVIEW_MAX_SIDE)
    assert max(width, height) == PREVIEW_MAX_SIDE
    np.testing.assert_array_equal(canvas.image(), image)
