"""World-space display metadata and transparent previews never alter saved pixels."""

import base64
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from gamepilot.nav import scan, stitcher, store
from gamepilot.nav.canvas import MAX_SIDE, Canvas, CanvasLimitError
from gamepilot.nav.stitcher import Outcome, Stitcher


def decode_preview(url):
    return cv2.imdecode(np.frombuffer(base64.b64decode(url.split(",", 1)[1]), dtype=np.uint8), cv2.IMREAD_UNCHANGED)


def test_canvas_origin_tracks_image_bounds_not_allocation_margin():
    canvas = Canvas()
    assert canvas.origin == (0, 0)
    frame = np.full((16, 24, 3), 90, dtype=np.uint8)
    canvas.place(frame, (30, 40))
    assert canvas.origin == (30, 40)
    assert canvas.size == (24, 16)
    canvas.place(frame, (-120, -150))
    assert canvas.origin == (-120, -150)
    assert canvas.size == (174, 206)
    canvas.place(frame, (100, 90))
    assert canvas.origin == (-120, -150)
    assert canvas.size == (244, 256)
    with pytest.raises(CanvasLimitError):
        canvas.place(frame, (MAX_SIDE, 0))
    assert canvas.origin == (-120, -150)
    with pytest.raises(AttributeError):
        canvas.origin = (0, 0)


def test_stitcher_rect_retains_last_successful_placement(monkeypatch):
    # Isolate placement metadata from the independently tested content gate.
    monkeypatch.setattr(stitcher, "observable_content", lambda gray: True)
    monkeypatch.setattr(stitcher, "verify_overlap", lambda *args, **kwargs: (1.0, 0.0))
    target = Stitcher()
    frame = np.zeros((16, 24, 3), dtype=np.uint8)
    assert target.origin == (0, 0) and target.frame_rect is None
    assert target.feed(frame) is Outcome.PLACED
    assert target.frame_rect == (0, 0, 24, 16)
    alignment = SimpleNamespace(x=-12, y=-8)
    monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: alignment)
    assert target.feed(frame) is Outcome.PLACED
    assert target.origin == (-12, -8)
    assert target.frame_rect == (-12, -8, 24, 16)
    assert target.feed(frame) is Outcome.UNCHANGED
    assert target.feed(frame[:8]) is Outcome.SKIPPED
    assert target.feed(np.zeros((24, 24, 3), dtype=np.uint8)) is Outcome.SKIPPED
    monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: None)
    assert target.feed(np.full_like(frame, 100)) is Outcome.WAITING
    assert target.frame_rect == (-12, -8, 24, 16)
    target._last_gray = None  # Isolate canvas-limit metadata from overlap acceptance.
    monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: SimpleNamespace(x=MAX_SIDE, y=0))
    assert target.feed(frame) is Outcome.SKIPPED
    assert target.full
    assert target.frame_rect == (-12, -8, 24, 16)
    assert target.origin == (-12, -8)
    with pytest.raises(AttributeError):
        target.frame_rect = None


def test_scan_publishes_world_rect_and_transparent_unknown_not_black_pixels(monkeypatch):
    # Black source pixels remain valid for canvas alpha independently of admission.
    monkeypatch.setattr(stitcher, "observable_content", lambda gray: True)
    monkeypatch.setattr(stitcher, "verify_overlap", lambda *args, **kwargs: (1.0, 0.0))
    source = SimpleNamespace(last_frame=np.zeros((16, 24, 3), dtype=np.uint8), index=0)
    session = scan.ScanSession(source, (0, 0, 1, 1))
    empty = session.snapshot()
    assert (empty["originX"], empty["originY"], empty["frameRect"]) == (0, 0, None)
    assert empty["preview"] is None
    assert session._consume_once()
    first = session.snapshot()
    assert first["frameRect"] == {"x": 0, "y": 0, "width": 24, "height": 16}
    monkeypatch.setattr(stitcher, "register", lambda *args, **kwargs: SimpleNamespace(x=-12, y=-8))
    source.index += 1
    assert session._consume_once()
    snapshot = session.snapshot()
    assert (snapshot["originX"], snapshot["originY"]) == (-12, -8)
    assert snapshot["frameRect"] == {"x": -12, "y": -8, "width": 24, "height": 16}
    assert (snapshot["width"], snapshot["height"]) == (36, 24)
    preview = decode_preview(snapshot["preview"])
    coverage = session._stitcher.coverage()
    assert preview.shape == (24, 36, 4)
    assert np.array_equal(preview[:, :, 3], coverage.astype(np.uint8) * 255)
    assert not preview[:, :, :3].any()  # Observed black pixels remain opaque.
    assert preview[0, -1, 3] == 0 and preview[0, 0, 3] == 255
    # Nested metadata must not let status clients mutate a published snapshot.
    snapshot["frameRect"]["x"] = 999
    assert session.snapshot()["frameRect"]["x"] == -12
    source.index += 1
    assert session._consume_once()  # unchanged placement: preview cache is reusable
    unchanged = session.snapshot()
    assert unchanged["preview"] == snapshot["preview"]
    assert unchanged["frameRect"]["x"] == -12
    assert first["frameRect"]["x"] == 0
    image = session.stop()
    assert image.shape == (24, 36, 3)
    assert np.array_equal(image, preview[:, :, :3])


@pytest.mark.parametrize("dtype", [np.uint8, np.float32])
def test_preview_encoder_preserves_alpha_when_downscaling(dtype):
    image = np.zeros((8, 16, 4), dtype=dtype)
    image[:, :, :3] = (10, 30, 70)
    image[:, 8:, 3] = 255
    url, width, height = store.preview_data_url(image, max_side=8)
    decoded = decode_preview(url)
    assert (width, height) == (8, 4)
    assert decoded.shape == (4, 8, 4)
    assert not decoded[:, :4, 3].any()
    assert (decoded[:, 4:, 3] == 255).all()
    assert (decoded[:, :, :3] == (10, 30, 70)).all()


@pytest.mark.parametrize("channels", [None, 1, 3])
def test_preview_encoder_keeps_non_alpha_inputs_bgr(channels):
    shape = (4, 8) if channels is None else (4, 8, channels)
    url, width, height = store.preview_data_url(np.full(shape, 80, dtype=np.uint8))
    decoded = decode_preview(url)
    assert (width, height) == (8, 4)
    assert decoded.shape == (4, 8, 3)
    assert (decoded == 80).all()
