"""Native bounded codec jitter uses a fixed anchor, never a drifting reference."""
from types import SimpleNamespace

import numpy as np

from gamepilot.nav.scan_frame_buffer import NativeScanFrameBuffer


def offer(buffer, index, image):
    buffer.offer(SimpleNamespace(index=index, ts=float(index), image=image))


def test_thousand_plus_minus_one_codec_inputs_coalesce_against_fixed_native_anchor():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    rng = np.random.default_rng(449)
    anchor = rng.integers(10, 245, (90, 100, 3), np.uint8)
    offer(buffer, 0, anchor)
    first_arrival = buffer.last_arrived
    for index in range(1, 1001):
        noise = rng.integers(-1, 2, anchor.shape, np.int16)
        offer(buffer, index, (anchor.astype(np.int16) + noise).astype(np.uint8))
    assert buffer.snapshot()['frames'] == 1
    assert buffer.coalesced == 1000 and buffer.snapshot()['dropped'] == 0
    assert buffer.last_arrived > first_arrival
    assert np.array_equal(buffer.candidates()[0].crop, anchor)


def test_cumulative_channel_change_at_three_is_not_hidden_by_moving_baseline():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    anchor = np.full((90, 100, 3), 100, np.uint8)
    for index in range(4):
        offer(buffer, index, anchor + index)
    assert [frame.index for frame in buffer.candidates()] == [0, 3]
    assert buffer.coalesced == 2


def test_one_pixel_high_contrast_scroll_retains_native_motion_bridge():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    anchor = np.full((90, 100, 3), 240, np.uint8)
    anchor[10:75:7, 15:83] = 20
    offer(buffer, 0, anchor)
    offer(buffer, 1, np.roll(anchor, 1, axis=0))
    assert [frame.index for frame in buffer.candidates()] == [0, 1]
    assert buffer.coalesced == 0


def test_single_changed_native_channel_above_bound_retained_even_outside_sample_grid():
    buffer = NativeScanFrameBuffer((0, 0, 1, 1))
    anchor = np.full((90, 100, 3), 100, np.uint8)
    changed = anchor.copy()
    changed[3, 5, 1] += 3
    offer(buffer, 0, anchor)
    offer(buffer, 1, changed)
    assert [frame.index for frame in buffer.candidates()] == [0, 1]
    assert np.array_equal(buffer.candidates()[1].crop, changed)
