"""Direction changes must preserve native world coordinates and first-source pixels."""
import json
import os
from pathlib import Path

import cv2
import numpy as np
import pytest

from gamepilot.nav.stitcher import Outcome, Stitcher


def world():
    image = np.full((950, 1100, 3), 225, np.uint8)
    rng = np.random.default_rng(517)
    for index in range(150):
        x, y = rng.integers(15, 900, size=2)
        color = tuple(int(v) for v in rng.integers(15, 200, size=3))
        cv2.rectangle(image, (int(x), int(y)), (int(x + 45), int(y + 25)), color, -1)
        cv2.putText(image, str(index), (int(x), int(y + 40)), cv2.FONT_HERSHEY_SIMPLEX, .45, color, 1)
    return image


@pytest.mark.parametrize('points', [
    [(250, 250), (320, 250), (390, 250), (320, 250), (250, 250), (180, 250), (110, 250)],
    [(250, 250), (250, 320), (250, 390), (250, 320), (250, 250), (250, 180)],
    [(250, 250), (310, 295), (370, 340), (310, 295), (250, 250), (190, 205)],
    [(250, 250), (320, 250), (320, 320), (250, 320), (250, 250), (180, 180)],
])
def test_multidirectional_native_coordinates(points):
    scene = world()
    stitcher = Stitcher()
    for x, y in points:
        outcome = stitcher.feed(scene[y:y + 320, x:x + 400].copy())
        assert outcome in (Outcome.PLACED, Outcome.UNCHANGED)
        assert stitcher.frame_rect == (x - 250, y - 250, 400, 320)
    left, top = stitcher.origin
    width, height = stitcher.size
    expected = scene[top + 250:top + 250 + height, left + 250:left + 250 + width]
    seen = stitcher.coverage()
    assert np.array_equal(stitcher.image()[seen], expected[seen])


def test_local_real_horizontal_translucent_page_trace():
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
    capture = root / 'df7856b036f448508e82278c88d144ac'
    if not (capture / 'trace.json').is_file():
        pytest.skip('Private device trace is not a portable fixture')
    records = json.loads((capture / 'trace.json').read_text(encoding='utf-8'))['frames']
    stitcher = Stitcher()
    outcomes = []
    for record in records:
        frame = cv2.imread(str(capture / record['file']))
        outcomes.append(stitcher.feed(frame))
    assert Outcome.UNALIGNED not in outcomes
    assert stitcher.placed >= 8
    assert stitcher.frame_rect == (420, 0, 651, 602)
    assert stitcher.size == (1071, 602)
    assert stitcher.error is None


def test_local_horizontal_panel_border_does_not_veto_real_translation():
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
    capture = root / 'f4429c2ed4ae4467b7d9bd775468dfff'
    if not (capture / 'reference.png').is_file():
        pytest.skip('Private horizontal capture is not portable')
    reference = cv2.imread(str(capture / 'reference.png'))
    current = cv2.imread(str(capture / 'current.png'))
    stitcher = Stitcher()
    assert stitcher.feed(reference) is Outcome.PLACED
    assert stitcher.feed(current) is Outcome.PLACED
    assert stitcher.frame_rect == (-85, 0, 709, 786)
    assert stitcher.size == (794, 786)
    assert np.array_equal(stitcher.image()[:, 85:], reference)


def test_local_horizontal_content_mosaic_reaches_second_step():
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
    capture = root / 'f4429c2ed4ae4467b7d9bd775468dfff'
    if not (capture / 'trace.json').is_file():
        pytest.skip('Private horizontal capture is not portable')
    records = json.loads((capture / 'trace.json').read_text(encoding='utf-8'))['frames']
    stitcher = Stitcher()
    for record in records[:9]:
        assert stitcher.feed(cv2.imread(str(capture / record['file']))) in (Outcome.PLACED, Outcome.UNCHANGED)
    assert stitcher.frame_rect == (-170, 0, 709, 786)
    assert stitcher.placed == 3
    assert stitcher.size == (879, 786)
    # New strips remain exact native pixels under approved mosaic ownership.
    latest = cv2.imread(str(capture / records[8]['file']))
    assert np.array_equal(stitcher.image()[:, :85], latest[:, :85])
    for record in records[9:]:
        stitcher.feed(cv2.imread(str(capture / record['file'])))
    # Return motion must recover against immutable source pixels instead of
    # being permanently stranded by independently changing mosaic wallpaper.
    assert stitcher.placed >= 7
    assert stitcher.frame_rect == (-18, 0, 709, 786)
    assert stitcher.size == (879, 786)


def test_local_launcher_scaling_waits_without_poisoning_canvas():
    root = Path(os.environ.get('APPDATA', '')) / 'gamepilot/nav-maps/diagnostics/default'
    capture = root / '6a682f91616b4973b526cd5dc522a29c'
    if not (capture / 'reference.png').is_file():
        pytest.skip('Private launcher capture is not portable')
    reference = cv2.imread(str(capture / 'reference.png'))
    current = cv2.imread(str(capture / 'current.png'))
    stitcher = Stitcher()
    assert stitcher.feed(reference) is Outcome.PLACED
    anchors = stitcher._source_anchors
    for _ in range(9):
        assert stitcher.feed(current) is Outcome.WAITING
        assert stitcher.error is None
        assert stitcher._source_anchors is anchors
        assert stitcher.placed == 1
        assert np.array_equal(stitcher.image(), reference)
    assert stitcher.feed(reference) is Outcome.UNCHANGED
