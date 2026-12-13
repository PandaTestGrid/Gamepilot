import numpy as np

from gamepilot.nav.scan import ScanSession


def test_known_revisit_updates_frame_without_reencoding(monkeypatch):
    session = ScanSession(object(), (0., 0., 1., 1.))
    image = np.random.default_rng(9).integers(0, 256, (80, 240, 3), dtype=np.uint8)
    stitcher = session._stitcher
    stitcher._canvas.seed(image, np.ones(image.shape[:2], bool))
    stitcher._frame_size = (80, 80)
    calls = []

    def encode(*args):
        calls.append(True)
        return 'preview', 240, 80

    monkeypatch.setattr('gamepilot.nav.scan.encode_scan_preview', encode)
    session._publish()
    first = session._published_image
    stitcher._canvas.place(image[:, 160:], (160, 0))
    stitcher._position = (160, 0)
    stitcher.placed += 1
    session._publish()
    assert len(calls) == 1
    assert session._published_image is first
    assert session._published['frameRect']['x'] == 160
    assert session._published['placed'] == 1
    session._verification_pool.close_nonblocking()
