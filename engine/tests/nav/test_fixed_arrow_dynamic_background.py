"""Known synthetic foreground over scrolling terrain; no real-game claims."""
import cv2
import numpy as np
import pytest

from gamepilot.nav import fixed_arrow_matcher as matcher

from .test_fixed_arrow_matcher import fixture, profile, sample


def moving_terrain(mask, offset, *, yellow=False, opacity=1.):
    yy, xx = np.indices(mask.shape)
    xx = xx + offset
    if yellow:
        # Deliberately close to the foreground's learned hue: color alone cannot
        # distinguish this background, but the foreground geometry is known.
        background = np.stack((20 + 4 * np.sin(xx / 7),
                               210 + 4 * np.cos(yy / 9),
                               240 + 4 * np.sin((xx + yy) / 8)), axis=2)
    else:
        gray = 120 + 35 * np.sin(xx / 7) + 20 * np.cos(yy / 9)
        background = np.repeat(gray[:, :, None], 3, axis=2)
    alpha = cv2.GaussianBlur(mask.astype(np.float32), (3, 3), .6) * opacity
    foreground = np.array((20, 210, 240), np.float32)
    return np.clip(alpha[:, :, None] * foreground + (1 - alpha[:, :, None]) * background,
                   0, 255).astype(np.uint8)


@pytest.mark.parametrize('offset', [0, 10, 30, 60])
def test_known_arrow_over_scrolling_neutral_texture(offset):
    image, mask = fixture('arrow')
    result = matcher.analyze(moving_terrain(mask, offset), profile(sample(image)))
    assert result['status'] == 'matched', result
    assert matcher._distance(result['selected']['angle'], 0) <= 2


@pytest.mark.parametrize('offset', [0, 10, 30, 60])
def test_gold_terrain_collision_is_rejected_without_fabricated_heading(offset):
    image, mask = fixture('arrow')
    result = matcher.analyze(moving_terrain(mask, offset, yellow=True), profile(sample(image)))
    # Current limitation is explicit: same-hue terrain merges with the icon.
    # This regression locks safety, NOT a claim that movement is solved.
    assert result['status'] in ('not_found', 'ambiguous')
    assert 'selected' not in result
    assert result['reason'] == 'foreground_merged'


@pytest.mark.parametrize('offset', [0, 10, 30, 60])
def test_antialiased_translucent_arrow_over_moving_neutral_background(offset):
    image, mask = fixture('arrow')
    result = matcher.analyze(moving_terrain(mask, offset, opacity=.85), profile(sample(image)))
    assert result['status'] == 'matched'
    assert matcher._distance(result['selected']['angle'], 0) <= 2


def test_uniform_gold_background_must_not_produce_heading():
    image, _mask = fixture('arrow')
    result = matcher.analyze(np.full_like(image, (20, 210, 240)), profile(sample(image)))
    assert result['status'] != 'matched'
    assert result['reason'] == 'foreground_merged'
    assert 'selected' not in result


@pytest.mark.parametrize('offset', [0, 30])
def test_unresolved_translucency_does_not_reuse_a_previous_heading(offset):
    image, mask = fixture('arrow')
    data = profile(sample(image))
    assert matcher.analyze(moving_terrain(mask, offset), data)['status'] == 'matched'
    # This measured opacity falls outside the calibrated chroma evidence. Reject
    # explicitly rather than drawing the reference silhouette into missing pixels.
    result = matcher.analyze(moving_terrain(mask, offset, opacity=.7), data)
    assert result['status'] == 'not_found'
    assert result['reason'] == 'no_foreground'
    assert 'selected' not in result
