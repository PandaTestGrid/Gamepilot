"""倒计时闹钟（轮到谁）检测：合成图验证位置、排除带白字的图标、几个位置同时有时不猜。"""

import cv2
import numpy as np

from gamepilot.core.extensions.turn_clock import detect_turn_clock

W, H = 1920, 864


def canvas():
    return np.full((H, W, 3), (120, 90, 60), np.uint8)


def draw_clock(frame, cx, cy, *, radius=40, color=(40, 160, 245)):
    """金橙色的圆 + 圆心白色数字块（BGR）。"""
    cv2.circle(frame, (cx, cy), radius, color, -1)
    cv2.rectangle(frame, (cx - 14, cy - 16), (cx + 14, cy + 16), (255, 255, 255), -1)
    return frame


def test_clock_position_tells_whose_turn():
    for seat, (cx, cy) in {"self": (845, 480), "left": (650, 280), "right": (1260, 290)}.items():
        clock = detect_turn_clock(draw_clock(canvas(), cx, cy))
        assert clock is not None and clock.seat == seat
        assert abs(clock.x + clock.width / 2 - cx) < 6 and abs(clock.y + clock.height / 2 - cy) < 6


def test_red_clock_when_time_is_running_out():
    clock = detect_turn_clock(draw_clock(canvas(), 845, 480, color=(60, 60, 235)))
    assert clock is not None and clock.seat == "self"


def test_scales_with_the_frame_size():
    small = cv2.resize(draw_clock(canvas(), 845, 480), (W // 2, H // 2), interpolation=cv2.INTER_AREA)
    clock = detect_turn_clock(small)
    assert clock is not None and clock.seat == "self"


def test_no_clock_or_unclear_returns_none():
    assert detect_turn_clock(canvas()) is None
    # 圆里没有白色数字（比如纯色圆形图标）
    plain = canvas()
    cv2.circle(plain, (845, 480), 40, (40, 160, 245), -1)
    assert detect_turn_clock(plain) is None
    # 带白字的图标（白色在下缘，像「地主」头盔）不是闹钟
    hat = canvas()
    cv2.circle(hat, (845, 480), 40, (40, 160, 245), -1)
    cv2.rectangle(hat, (815, 500), (875, 515), (255, 255, 255), -1)
    assert detect_turn_clock(hat) is None
    # 两个位置同时有同样的闹钟：分不清，不猜
    both = draw_clock(draw_clock(canvas(), 845, 480), 1260, 290)
    assert detect_turn_clock(both) is None


def test_user_marked_regions_are_the_only_windows_and_report_their_id():
    frame = draw_clock(canvas(), 300, 700)  # 内置窗口之外的位置
    assert detect_turn_clock(frame) is None
    marked = {"up": (200 / W, 600 / H, 200 / W, 200 / H), "down": (1500 / W, 300 / H, 200 / W, 200 / H)}
    clock = detect_turn_clock(frame, marked)
    assert clock is not None and clock.seat == "up" and clock.source == "regions"
    # 闹钟不在任何标出的区域里：看不到
    assert detect_turn_clock(draw_clock(canvas(), 845, 480), marked) is None
    # 没标区域用内置窗口，来源是 default
    default = detect_turn_clock(draw_clock(canvas(), 845, 480))
    assert default is not None and default.source == "default"


def test_clock_regions_parameter_validation():
    import pytest

    from gamepilot.core.extensions.newclassify import clock_regions

    good = [{"id": "self", "x": 0.3, "y": 0.5, "width": 0.1, "height": 0.2}]
    assert clock_regions(good) == {"self": (0.3, 0.5, 0.1, 0.2)}
    assert clock_regions([]) == {}
    for bad in (
        "x",
        [{"id": "hand", "x": 0, "y": 0, "width": 0.1, "height": 0.1}],
        [{"id": "up", "x": 0.95, "y": 0, "width": 0.1, "height": 0.1}],
        [{"id": "up", "x": 0, "y": 0, "width": 0, "height": 0.1}],
        [good[0], good[0]],
        [{"id": "up", "x": 0, "y": 0, "width": 0.1}],
    ):
        with pytest.raises(ValueError):
            clock_regions(bad)
