"""Diagnostic reject stages do not change registration decisions or thresholds."""
import numpy as np
import pytest

from gamepilot.nav import registration
from gamepilot.nav.canvas import Canvas


@pytest.mark.parametrize("stage", ["overlap", "detail", "consensus", "ambiguous"])
def test_rejection_stage_and_counts(stage, monkeypatch):
    image = np.random.default_rng(4).integers(0, 256, (64, 64, 3), np.uint8)
    canvas = Canvas()
    canvas.place(image, (0, 0))
    # Proposals and scores are deterministic; production decisions stay unchanged.
    monkeypatch.setattr(registration, "_coarse_candidates", lambda *args: [(38, 38), (48, 38)])
    monkeypatch.setattr(registration, "_local_candidates", lambda *args: [])
    def sample(window, *args):
        if stage == "overlap":
            return 0., -1.
        if stage == "detail" and window.dtype == np.float32:
            return 0., -1.
        return 5., 1.
    monkeypatch.setattr(registration, "_sample_score", sample)
    monkeypatch.setattr(registration, "verify_overlap", lambda *args, **kwargs: None if stage == "consensus" else 1.)
    evidence = {}
    gray = registration.to_gray(image)
    assert registration.register(canvas, gray, (0, 0)) is None
    assert registration.register(canvas, gray, (0, 0), diagnostic=evidence) is None
    assert evidence["stage"] == stage
    assert evidence["candidate_count"] == 2
    if stage != "ambiguous":
        assert evidence["rejected"][stage] == 2
    else:
        assert evidence["accepted_count"] == 2
