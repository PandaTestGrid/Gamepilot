"""The engine's ground mesh must equal what the browser's builders produced for the same scenes.

``fixtures/ground_mesh_golden.json`` was generated once from those builders; they have since been removed, so
the file is frozen reference data and is not regenerated.
"""
from __future__ import annotations

import base64
import json
from pathlib import Path

import numpy as np
import pytest

from gamepilot.nav.forward_route_mesh import ground_segments, occlusion_segments

FIXTURE = Path(__file__).parent / "fixtures" / "ground_mesh_golden.json"
CASES = json.loads(FIXTURE.read_text())["cases"]


def _array(text: str, dtype: str, shape: tuple[int, ...]) -> np.ndarray:
    return np.frombuffer(base64.b64decode(text), dtype=dtype).reshape(shape).copy()


def _canonical(segments: np.ndarray) -> np.ndarray:
    """Order-independent form: endpoints ordered within a segment, segments sorted by rounded value."""
    segments = np.asarray(segments, dtype=np.float64).reshape(-1, 4)
    swap = (segments[:, 0] > segments[:, 2]) | ((segments[:, 0] == segments[:, 2]) & (segments[:, 1] > segments[:, 3]))
    segments = np.where(swap[:, None], segments[:, [2, 3, 0, 1]], segments)
    order = np.lexsort(np.round(segments, 6).T[::-1])
    return segments[order]


def _run(case: dict) -> np.ndarray:
    h, w = case["h"], case["w"]
    safe = _array(case["safe"], "u1", (h, w)).astype(bool)
    if case["kind"] == "ground":
        depth = _array(case["depth"], "<f4", (case["dh"], case["dw"]))
        only = None if case["only"] is None else _array(case["only"], "u1", (h, w)).astype(bool)
        return ground_segments(safe, depth, only)
    depth = _array(case["depth"], "<f4", (h, w))
    return occlusion_segments(safe, depth, tuple(case["mask"]), tuple(case["anchor"]), [tuple(r) for r in case["exclusions"]])


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_segments_match_the_browser(case):
    expected = np.asarray(case["segments"], dtype=np.float64).reshape(-1, 4)
    actual = _run(case)
    assert actual.shape == expected.shape, f"{len(actual)} segments, the browser drew {len(expected)}"
    np.testing.assert_allclose(_canonical(actual), _canonical(expected), atol=1e-9, rtol=0)


def test_the_fixture_covers_empty_and_dense_cases():
    counts = {case["name"]: len(case["segments"]) for case in CASES}
    assert counts["flat-depth"] == 0 and counts["occlusion-manual-exclusion"] == 0
    assert counts["random-1"] > 1000 and counts["occlusion-base"] > 100
