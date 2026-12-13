"""Waypoint following: map north, camera-relative joystick and fail-closed clocks."""

import math
from dataclasses import FrozenInstanceError

import pytest

from gamepilot.nav.follow_logic import FollowConfig, Follower


def north(path, **kwargs):
    return Follower(path, FollowConfig(steeringMode="north-up", **kwargs))


def stopped(command, state):
    assert command.state == state
    assert (command.dx, command.dy) == (0, 0)


@pytest.mark.parametrize(
    ("goal", "expected"),
    [((0, -100), (0, -1)), ((100, 0), (1, 0)), ((0, 100), (0, 1)), ((-100, 0), (-1, 0))],
)
def test_north_up_cardinals_without_facing(goal, expected):
    command = north([goal]).step((0, 0), None, 0)
    assert command.state == "running"
    assert (command.dx, command.dy) == pytest.approx(expected, abs=1e-12)
    assert command.distance == 100
    assert command.targetIndex == 0


@pytest.mark.parametrize(
    ("goal", "expected"),
    [((0, -100), (-1, 0)), ((100, 0), (0, -1)), ((0, 100), (1, 0)), ((-100, 0), (0, 1))],
)
def test_camera_east_rotates_world_directions(goal, expected):
    command = Follower([goal]).step((0, 0), 90, 0)
    assert (command.dx, command.dy) == pytest.approx(expected, abs=1e-12)


def test_offset_is_clockwise_and_wraps_large_facing():
    command = Follower([(100, 0)], FollowConfig(directionOffset=90)).step((0, 0), 450, 0)
    assert (command.dx, command.dy) == pytest.approx((1, 0), abs=1e-12)


def test_unit_vector_diagonal():
    command = north([(100, -100)]).step((0, 0), None, 0)
    assert command.dx == pytest.approx(2**-0.5)
    assert math.hypot(command.dx, command.dy) == pytest.approx(1)


def test_waypoint_order_and_final_arrival_latched():
    follower = north([(0, 0), (100, 0), (100, 100)])
    first = follower.step((0, 0), None, 0)
    assert first.targetIndex == 1
    assert first.distance == 100
    second = follower.step((100, 0), None, 1)
    assert second.targetIndex == 2
    assert (second.dx, second.dy) == pytest.approx((0, 1), abs=1e-12)
    final = follower.step((100, 88), None, 2)
    stopped(final, "arrived")
    assert final.targetIndex == 2
    assert final.distance == 12
    assert follower.step(None, None, 999) == final


def test_lookahead_does_not_cut_unreached_corner():
    follower = north([(100, 0), (100, 100)], lookahead=300)
    command = follower.step((50, 0), None, 0)
    assert command.targetIndex == 0
    assert (command.dx, command.dy) == pytest.approx((1, 0), abs=1e-12)
    # Being near a later waypoint does not advance past the earlier waypoint.
    assert follower.step((100, 100), None, 1).targetIndex == 0


def test_single_point_and_duplicate_points_arrive_immediately():
    stopped(north([(5, 5)]).step((5, 5), None, 0), "arrived")
    command = north([(0, 0), (0, 0), (0, 0)]).step((0, 0), None, 0)
    stopped(command, "arrived")
    assert command.targetIndex == 2


def test_timeout_is_elapsed_monotonic_time_and_latched():
    follower = north([(1000, 0)], maxSeconds=3, stuckSeconds=30)
    assert follower.step((0, 0), None, 100).state == "running"
    assert follower.step((10, 0), None, 102).state == "running"
    final = follower.step((20, 0), None, 103)
    stopped(final, "timeout")
    assert follower.step((1000, 0), None, 104) == final


def test_stuck_only_after_commanded_movement_and_resets_with_displacement():
    follower = north([(1000, 0)], stuckSeconds=2)
    assert follower.step((0, 0), None, 100).state == "running"
    assert follower.step((0.4, 0), None, 101).state == "running"
    # Displacement is measured from anchor; slow subpixel progress is not stuck.
    assert follower.step((1.1, 0), None, 102).state == "running"
    assert follower.step((1.1, 0), None, 103).state == "running"
    final = follower.step((1.1, 0), None, 104)
    stopped(final, "stuck")
    assert follower.step((1000, 0), None, 105) == final


@pytest.mark.parametrize("missing", ["pose", "facing"])
def test_lost_stops_immediately_and_recovery_does_not_count_gap_as_stuck(missing):
    follower = Follower([(1000, 0)], FollowConfig(stuckSeconds=2))
    assert follower.step((0, 0), 0, 0).state == "running"
    command = follower.step(None if missing == "pose" else (0, 0), None if missing == "facing" else 0, 1)
    stopped(command, "lost")
    assert command.distance is None
    assert follower.step((0, 0), 0, 20).state == "running"
    assert follower.step((0, 0), 0, 21).state == "running"
    stopped(follower.step((0, 0), 0, 22), "stuck")


def test_pause_freezes_timeout_and_requires_fresh_step_on_resume():
    follower = north([(1000, 0)], stuckSeconds=2, maxSeconds=4)
    follower.step((0, 0), None, 0)
    stopped(follower.pause(1), "paused")
    stopped(follower.step((0, 0), None, 100), "paused")
    stopped(follower.pause(101), "paused")
    stopped(follower.resume(102), "lost")
    assert follower.step((0, 0), None, 102).state == "running"
    assert follower.step((2, 0), None, 104).state == "running"
    stopped(follower.step((4, 0), None, 105), "timeout")


def test_reset_restarts_path_clock_and_terminal_state():
    follower = north([(0, 0), (100, 0)])
    follower.step((0, 0), None, 50)
    stopped(follower.step((100, 0), None, 51), "arrived")
    follower.reset()
    command = follower.step((-100, 0), None, 0)
    assert command.state == "running"
    assert command.targetIndex == 0
    assert command.distance == 100


@pytest.mark.parametrize("bad", [None, True, False, float("nan"), float("inf"), -float("inf"), "10"])
@pytest.mark.parametrize("field", ["tolerance", "lookahead", "stuckSeconds", "maxSeconds", "directionOffset"])
def test_config_rejects_nonfinite_bool_and_non_numeric(field, bad):
    with pytest.raises(ValueError):
        FollowConfig.from_dict({field: bad})


@pytest.mark.parametrize(
    ("field", "bad"),
    [
        ("tolerance", 1),
        ("tolerance", 201),
        ("lookahead", 1),
        ("lookahead", 301),
        ("stuckSeconds", 0),
        ("stuckSeconds", 31),
        ("maxSeconds", 0),
        ("maxSeconds", 601),
        ("steeringMode", "arrow"),
        ("steeringMode", True),
    ],
)
def test_config_ranges_and_mode(field, bad):
    with pytest.raises(ValueError):
        FollowConfig.from_dict({field: bad})


def test_config_defaults_boundaries_and_unknown_fields():
    config = FollowConfig.from_dict({})
    assert config == FollowConfig(12, 30, 5, 120, "camera-relative", 0)
    FollowConfig(2, 2, 1, 1)
    FollowConfig(200, 300, 30, 600)
    with pytest.raises(ValueError):
        FollowConfig.from_dict({"unexpected": 1})
    with pytest.raises(FrozenInstanceError):
        config.tolerance = 20


@pytest.mark.parametrize("path", [[], None, True, [(True, 0)], [(0, float("inf"))], [(0,)], [(0, 0, 0)]])
def test_invalid_path_rejected(path):
    with pytest.raises(ValueError):
        Follower(path)


@pytest.mark.parametrize("pose", [None, True, (True, 0), (0, float("nan")), (0,), "0,0"])
def test_invalid_pose_lost_and_zero(pose):
    stopped(north([(100, 0)]).step(pose, None, 0), "lost")


@pytest.mark.parametrize("facing", [None, True, float("nan"), float("inf"), "90"])
def test_invalid_required_facing_lost_and_zero(facing):
    stopped(Follower([(100, 0)]).step((0, 0), facing, 0), "lost")


@pytest.mark.parametrize("now", [True, None, float("nan"), float("inf"), "1"])
def test_invalid_clock_is_latched_error(now):
    follower = north([(100, 0)])
    command = follower.step((0, 0), None, now)
    stopped(command, "error")
    assert command.error
    assert follower.step((0, 0), None, 10) == command


def test_clock_backwards_and_finite_delta_overflow_fail_closed():
    follower = north([(100, 0)])
    follower.step((0, 0), None, 10)
    stopped(follower.step((0, 0), None, 9), "error")
    stopped(north([(1e308, 0)]).step((-1e308, 0), None, 0), "error")


def test_path_is_copied_and_command_immutable():
    path = [[100, 0]]
    follower = north(path)
    path[0][0] = 0
    command = follower.step((0, 0), None, 0)
    assert command.distance == 100
    with pytest.raises(FrozenInstanceError):
        command.dx = 0
