import base64

import cv2
import numpy as np

from gamepilot.nav.scan_preview import encode_scan_preview


def decode(url):
    return cv2.imdecode(np.frombuffer(base64.b64decode(url.split(',')[1]), dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def test_native_preview_is_lossless_and_transparent():
    image = np.random.default_rng(4).integers(0, 256, (60, 80, 3), dtype=np.uint8)
    coverage = np.ones((60, 80), dtype=bool)
    coverage[:10] = False
    url, width, height = encode_scan_preview(image, coverage, 2560)
    result = decode(url)
    assert (width, height) == (80, 60)
    np.testing.assert_array_equal(result[:, :, :3], image)
    np.testing.assert_array_equal(result[:, :, 3], coverage * 255)


def test_resize_happens_before_bgra_allocation(monkeypatch):
    image = np.zeros((400, 3200, 3), np.uint8)
    coverage = np.ones(image.shape[:2], bool)
    original = np.dstack
    shapes = []

    def stack(items):
        shapes.append(items[0].shape)
        return original(items)

    monkeypatch.setattr(np, 'dstack', stack)
    url, width, height = encode_scan_preview(image, coverage, 1600)
    assert (width, height) == (1600, 200)
    assert shapes == [(200, 1600, 3)]
    assert decode(url).shape == (200, 1600, 4)
