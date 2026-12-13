"""Grouped walkable decision: summed ground classes, temporal mean, clean-up."""
from __future__ import annotations

import numpy as np
import pytest

from gamepilot.core.segmentation_output import validate
from gamepilot.core.segmentation_walkable import TemporalMean, WalkableOptions, classify, parse, walkable_ids
from tests.test_segmentation import request

LABELS = ["wall", "floor", "road", "grass"]


def split_ground(height=20, width=30):
    """Ground probability is split 3 ways: every single class stays below 0.34."""
    probs = np.zeros((4, height, width), np.float32)
    probs[0] = .02
    probs[1], probs[2], probs[3] = .33, .33, .32
    return probs


def test_walkable_ids_are_case_insensitive():
    assert walkable_ids(LABELS, (" Floor ", "GRASS", "missing")) == [1, 3]


def test_split_ground_survives_default_threshold_unlike_max_softmax():
    probs = split_ground()
    assert (probs.max(axis=0) < .4).all()  # legacy path would need conf <= .33
    result = classify(probs, [1, 2, 3], WalkableOptions(("floor", "road", "grass")), .25, (20, 30))
    assert (result >= 1).all() and (result != -1).all()


def test_wall_dominated_pixels_stay_blocked_and_pixel_noise_is_unified():
    probs = split_ground()
    probs[0, :, 15:] = .9
    probs[1:, :, 15:] = .0333
    result = classify(probs, [1, 2, 3], WalkableOptions(("floor", "road", "grass"), hole=0), .25, (20, 30))
    assert (result[:, :15] >= 1).all()
    assert (result[:, 16:] == 0).all()


def test_small_enclosed_patch_is_filled_but_large_one_is_not():
    probs = split_ground(100, 100)
    probs[0, 40:43, 40:43] = .9
    probs[1:, 40:43, 40:43] = .0333
    probs[0, 10:40, 60:90] = .9
    probs[1:, 10:40, 60:90] = .0333
    result = classify(probs, [1, 2, 3], WalkableOptions(("floor", "road", "grass"), hole=.003), .25, (100, 100))
    assert (result[40:43, 40:43] >= 1).all()
    assert (result[15:35, 65:85] == 0).all()


def test_connected_drops_walkable_islands_away_from_bottom():
    probs = np.zeros((4, 100, 100), np.float32)
    probs[0] = .9
    probs[1:] = .0333
    probs[0, 60:, :] = .02
    probs[1:, 60:, :] = .3267  # ground band at the bottom
    probs[0, 5:15, 5:15] = .02
    probs[1:, 5:15, 5:15] = .3267  # floating island
    options = WalkableOptions(("floor", "road", "grass"), hole=0, connected=True)
    result = classify(probs, [1, 2, 3], options, .25, (100, 100))
    assert (result[70:, :] >= 1).all()
    assert (result[7:13, 7:13] == -1).all()


def test_temporal_mean_suppresses_single_frame_flicker():
    options = WalkableOptions(("floor", "road", "grass"), frames=3, key="d", hole=0)
    temporal = TemporalMean()
    good, bad = split_ground(), split_ground()
    bad[0, :, :] = .9
    bad[1:] = .0333
    for _ in range(2):
        classify(good, [1, 2, 3], options, .25, (20, 30), temporal)
    result = classify(bad, [1, 2, 3], options, .25, (20, 30), temporal)
    assert (result >= 1).all()  # mean walk 0.66 vs rest 0.31 still wins


def test_temporal_resets_on_shape_change_and_off_state_is_independent():
    temporal = TemporalMean()
    one = np.ones((2, 2), np.float32)
    temporal.push("d", 3, one, one)
    walk, _ = temporal.push("d", 3, np.zeros((3, 3), np.float32), one)
    assert walk.shape == (3, 3) and not walk.any()
    assert temporal.push("d", 1, one, one)[0] is one


def test_parse_and_validate_walkable():
    assert parse(None) is None
    assert parse({"classes": ["floor"], "frames": 3}).frames == 3
    value = validate(request(mode="semantic", textPrompts=[], walkable={"classes": [" floor "], "frames": 3, "connected": True}))
    assert value["walkable"] == {"classes": ["floor"], "frames": 3, "connected": True}
    assert validate(request(mode="semantic", textPrompts=[]))["walkable"] is None


@pytest.mark.parametrize("walkable", [
    {"classes": []}, {"classes": [""]}, {"classes": ["floor"], "floor": 0}, {"classes": ["floor"], "frames": 9},
    {"classes": ["floor"], "frames": True}, {"classes": ["floor"], "bogus": 1}, {"classes": ["floor"], "connected": 1},
    {"classes": ["floor"], "ratio": float("nan")}, "floor",
])
def test_invalid_walkable(walkable):
    with pytest.raises(ValueError):
        validate(request(mode="semantic", textPrompts=[], walkable=walkable))


def test_walkable_is_accepted_for_yoloe_with_block_conf():
    value = validate(request(walkable={"classes": ["road"], "blockConf": .3}))
    assert value["walkable"] == {"classes": ["road"], "blockConf": .3}
    with pytest.raises(ValueError):
        validate(request(walkable={"classes": ["road"], "blockConf": 0}))


class _Tensor:
    def __init__(self, value):
        self.value = np.asarray(value)

    def cpu(self):
        return self

    def numpy(self):
        return self.value

    def __len__(self):
        return len(self.value)


def _result(masks, classes, scores):
    from types import SimpleNamespace
    return SimpleNamespace(boxes=_Boxes(classes, scores), masks=SimpleNamespace(data=_Tensor(masks)))


class _Boxes:
    def __init__(self, classes, scores):
        self.cls, self.conf = _Tensor(classes), _Tensor(scores)

    def __len__(self):
        return len(self.cls)


def _grouped(masks, classes, scores, conf=.01, **options):
    from gamepilot.core.segmentation_models import Segmenter
    shape = masks[0].shape
    opts = WalkableOptions(("road",), **{"hole": 0, **options})
    return Segmenter({})._yoloe_grouped(_result(np.array(masks), classes, scores), shape, opts, [0], conf)


def test_yoloe_low_confidence_obstacle_no_longer_stamps_holes_in_ground():
    ground = np.ones((40, 60), bool)
    speck = np.zeros((40, 60), bool)
    speck[10:20, 10:20] = True
    ids = _grouped([ground, speck], [0, 1], [.02, .05])  # obstacle at .05 < blockConf .25
    assert (ids[10:20, 10:20] == 0).all()
    assert (ids == 0).all()


def test_yoloe_confident_obstacle_still_blocks_and_survives_cleanup():
    ground = np.ones((40, 60), bool)
    rock = np.zeros((40, 60), bool)
    rock[10:14, 10:14] = True  # small enclosed patch: hole fill must not erase a real obstacle
    ids = _grouped([ground, rock], [0, 1], [.02, .6], hole=.05)
    assert (ids[10:14, 10:14] == 1).all()
    assert ids[0, 0] == 0


def test_yoloe_without_detections_is_all_unknown():
    from types import SimpleNamespace

    from gamepilot.core.segmentation_models import Segmenter
    empty = SimpleNamespace(boxes=_Boxes([], []), masks=None)
    ids = Segmenter({})._yoloe_grouped(empty, (8, 12), WalkableOptions(("road",)), [0], .01)
    assert (ids == -1).all()
