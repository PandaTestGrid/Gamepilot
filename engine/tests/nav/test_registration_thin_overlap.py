"""Thin or empty native overlap cannot establish distributed 2-D placement."""
import numpy as np
import pytest

from gamepilot.nav import scan, stitcher
from gamepilot.nav.prepared_verify import PreparedVerifier
from gamepilot.nav.registration import verify_overlap


@pytest.mark.parametrize("axis", [0, 1])
@pytest.mark.parametrize("width", [0, 1, 2, 3])
def test_thin_coverage_rejects_without_empty_grid_index(axis: int, width: int) -> None:
    old = np.random.default_rng(91).integers(0, 256, (64, 80), dtype=np.uint8)
    seen = np.zeros(old.shape, bool)
    if axis == 0:
        seen[12:12 + width, :] = True
    else:
        seen[:, 12:12 + width] = True
    assert verify_overlap(old, seen, old.copy()) is None
    prepared = PreparedVerifier(old, seen)
    assert prepared.verify(old.copy()) is None
    assert prepared.verify_pair(PreparedVerifier(old, seen), old.copy()) == (None, None)


@pytest.mark.parametrize("shape", [(4, 160), (160, 4), (127, 128), (128, 128)])
def test_valid_grid_boundaries_keep_identical_native_evidence(shape: tuple[int, int]) -> None:
    old = np.random.default_rng(92).integers(0, 256, shape, dtype=np.uint8)
    seen = np.ones(shape, bool)
    score = verify_overlap(old, seen, old.copy())
    prepared = PreparedVerifier(old, seen)
    assert score is not None and score >= .97
    assert prepared.verify(old.copy()) == pytest.approx(score)


def test_scan_keeps_last_publication_after_thin_overlap_rejection(monkeypatch: pytest.MonkeyPatch) -> None:
    from .test_scan import FakeDeviceSession, wait_until, world_texture

    source = FakeDeviceSession()
    session = scan.ScanSession(source, (0., 0., 1., 1.), device_id="thin-overlap-test")
    original = stitcher.Stitcher.feed
    calls = 0
    def feed(self, frame, *args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            gray = frame[:, :, 0]
            seen = np.zeros(gray.shape, bool)
            seen[2:3, :] = True
            assert verify_overlap(gray, seen, gray.copy()) is None
            self.error = stitcher.ERROR_UNALIGNED
            return stitcher.Outcome.UNALIGNED
        return original(self, frame, *args, **kwargs)
    monkeypatch.setattr(stitcher.Stitcher, "feed", feed)
    session.start()
    try:
        first = world_texture(100, 100)
        source.push(first)
        assert wait_until(lambda: session.snapshot()["placed"] == 1)
        preview = session.snapshot()["preview"]
        source.push(world_texture(100, 100, seed=27))
        assert wait_until(lambda: session.snapshot()["unaligned"] == 1)
        state = session.snapshot()
        assert state["active"] and state["error"] is None
        assert state["placed"] == 1 and state["preview"] == preview
        source.push(first.copy())
        assert wait_until(lambda: calls >= 3)
        assert session.snapshot()["active"]
    finally:
        session.cancel()
