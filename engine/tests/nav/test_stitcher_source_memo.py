"""Insufficient source memo is bounded, weak, and independent of latest frame."""
import gc
import weakref

import numpy as np

from gamepilot.nav import stitcher as module
from gamepilot.nav.source_pose import PoseEstimate
from gamepilot.nav.stitcher import Stitcher


def test_immutable_insufficient_reused_until_anchor_tuple_changes(monkeypatch):
    calls = []
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: calls.append(True) or PoseEstimate('insufficient', None, (), ()))
    stitcher = Stitcher()
    image = np.zeros((32, 32, 3), np.uint8)
    image.flags.writeable = False
    gray = np.zeros((32, 32), np.uint8)
    first = stitcher._estimate_source_pose(gray, image)
    stitcher._last_reference = np.ones((32, 32, 3), np.uint8)
    assert stitcher._estimate_source_pose(gray.copy(), image) is first
    assert len(calls) == 1
    stitcher._source_anchors = (object(),)
    stitcher._estimate_source_pose(gray, image)
    assert len(calls) == 2


def test_writable_and_readonly_views_are_not_memoized(monkeypatch):
    calls = []
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: calls.append(True) or PoseEstimate('insufficient', None, (), ()))
    stitcher = Stitcher()
    parent = np.zeros((32, 32, 3), np.uint8)
    view = parent.view()
    view.flags.writeable = False
    gray = np.zeros((32, 32), np.uint8)
    for image in (parent, view):
        stitcher._estimate_source_pose(gray, image)
        stitcher._estimate_source_pose(gray, image)
    assert len(calls) == 4 and not stitcher._source_memo


def test_memo_does_not_retain_pixels_and_dead_weakref_never_hits(monkeypatch):
    calls = []
    monkeypatch.setattr(module, 'estimate_pose', lambda *args: calls.append(True) or PoseEstimate('insufficient', None, (), ()))
    stitcher = Stitcher()
    gray = np.zeros((32, 32), np.uint8)
    image = np.zeros((32, 32, 3), np.uint8)
    image.flags.writeable = False
    stitcher._estimate_source_pose(gray, image)
    record = stitcher._source_memo[id(image)]
    reference = weakref.ref(image)
    del image
    gc.collect()
    assert reference() is None
    replacement = np.zeros((32, 32, 3), np.uint8)
    replacement.flags.writeable = False
    stitcher._source_memo[id(replacement)] = record  # simulate recycled id
    stitcher._estimate_source_pose(gray, replacement)
    assert len(calls) == 2
    for _ in range(12):
        current = replacement.copy()
        current.flags.writeable = False
        stitcher._estimate_source_pose(gray, current)
    assert len(stitcher._source_memo) <= 8
