"""Long maps preserve native pixels, with bounded dense allocation."""
import numpy as np
import pytest

from gamepilot.nav import canvas as module
from gamepilot.nav.canvas import Canvas, CanvasLimitError


def test_dense_area_budget_supports_four_times_previous_capacity():
    assert module.MAX_PIXELS == 128 * 1024 * 1024
    assert module.MAX_SIDE == 32768


def test_long_native_capture_exceeds_old_limit_without_resampling():
    scene = np.random.default_rng(331).integers(0, 256, (10000, 64, 3), dtype=np.uint8)
    canvas = Canvas()
    for top in range(0, 9501, 500):
        canvas.place(scene[top:top + 500], (0, top))
    assert canvas.size == (64, 10000)
    assert np.array_equal(canvas.image(), scene)
    assert canvas.coverage().all()
    assert canvas._sum.dtype == np.uint8
    assert canvas._count.dtype == bool


def test_area_limit_applies_inside_preallocated_margin(monkeypatch):
    monkeypatch.setattr(module, 'MAX_PIXELS', 1000)
    canvas = Canvas()
    canvas.place(np.ones((10, 20, 3), np.uint8), (0, 0))
    before = canvas.image()
    with pytest.raises(CanvasLimitError):
        canvas.place(np.ones((20, 60, 3), np.uint8), (0, 0))
    assert np.array_equal(canvas.image(), before)


def test_trimmed_growth_padding_preserves_negative_origin(monkeypatch):
    monkeypatch.setattr(module, 'MAX_PIXELS', 1000)
    canvas = Canvas()
    canvas.place(np.full((10, 20, 3), 17, np.uint8), (-10, -5))
    canvas.place(np.full((10, 60, 3), 23, np.uint8), (-20, -5))
    assert canvas.origin == (-20, -5)
    assert canvas.size == (60, 10)
    image = canvas.image()
    assert np.all(image[:, 10:30] == 17)
    assert np.all(image[:, :10] == 23)
    assert canvas._sum.nbytes + canvas._count.nbytes <= 4000
