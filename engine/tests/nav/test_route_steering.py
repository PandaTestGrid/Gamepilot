from __future__ import annotations

import math

import pytest

from gamepilot.nav.route_steering import LOOKAHEAD, RouteSteering, lookahead_point

ASPECT = 16 / 9


def line(dx_px: float, dy_px: float, n: int = 6):
    """Straight route from the feet, heading (dx_px, dy_px) in height units (aspect-corrected)."""
    return [(.5 + dx_px * i / n / ASPECT, .8 + dy_px * i / n) for i in range(n + 1)]


def test_straight_ahead_is_up_only():
    assert RouteSteering().direction(line(0, -.5), ASPECT) == (0.0, -1.0)


def test_forty_five_degrees_presses_both_keys():
    assert RouteSteering().direction(line(.4, -.4), ASPECT) == (1.0, -1.0)
    assert RouteSteering().direction(line(-.4, -.4), ASPECT) == (-1.0, -1.0)


def test_small_sideways_drift_does_not_press_a_side_key():
    # ~20 degrees off vertical: x share is .34, below the press threshold.
    assert RouteSteering().direction(line(.18, -.5), ASPECT) == (0.0, -1.0)


def test_hysteresis_holds_a_pressed_key_until_the_release_threshold():
    steering = RouteSteering()
    assert steering.direction(line(.4, -.4), ASPECT) == (1.0, -1.0)
    # x share ~.31: under PRESS (.38) but over RELEASE (.26) -> stays pressed.
    held = steering.direction(line(.16, -.5), ASPECT)
    assert held == (1.0, -1.0)
    # x share ~.16: below RELEASE -> released.
    assert steering.direction(line(.08, -.5), ASPECT) == (0.0, -1.0)


def test_aspect_ratio_is_applied_to_the_horizontal_axis():
    # dx=.04, dy=-.1 normalized. In pixels on a 16:9 frame that is (.071, .1): x share .58,
    # so the side key is pressed. Ignoring the aspect it would be .37 and stay released.
    assert RouteSteering().direction([(.5, .8), (.54, .7)], ASPECT) == (1.0, -1.0)
    assert RouteSteering().direction([(.5, .8), (.53, .6)], ASPECT) == (0.0, -1.0)


@pytest.mark.parametrize("points", [[], [(.5, .5)]])
def test_no_heading_for_degenerate_routes(points):
    steering = RouteSteering()
    assert steering.direction(points, ASPECT) == (0.0, 0.0)


def test_zero_length_route_resets_pressed_keys():
    steering = RouteSteering()
    steering.direction(line(.4, -.4), ASPECT)
    assert steering.direction([(.5, .5), (.5, .5)], ASPECT) == (0.0, 0.0)
    # After the reset the next heading starts from released keys again.
    assert steering.direction(line(.16, -.5), ASPECT) == (0.0, -1.0)


def test_lookahead_interpolates_along_the_polyline_in_height_units():
    points = [(.5, .9), (.5, .5), (.5, .1)]
    x, y = lookahead_point(points, ASPECT)
    assert (x, y) == pytest.approx((.5, .9 - LOOKAHEAD))
    # Crosses a vertex: the remainder continues on the second leg.
    x, y = lookahead_point(points, ASPECT, .6)
    assert y == pytest.approx(.3)


def test_lookahead_clamps_to_last_point_when_the_route_is_short():
    assert lookahead_point([(.5, .8), (.5, .75)], ASPECT) == (.5, .75)


def test_lookahead_uses_height_units_for_horizontal_legs():
    x, y = lookahead_point([(0.0, .5), (1.0, .5)], ASPECT, .2)
    assert y == .5
    assert x == pytest.approx(.2 / ASPECT)
    assert math.isclose(x * ASPECT, .2)
