from gamepilot.core.extensions.play_regions import assign_overlapping_regions

W = 1920
# 左框 0.27–0.56，右框 0.48–0.74（和用户实际配置同形）：中间 0.48–0.56 重叠
ROIS = [("down", 0.27, 0.16, 0.29, 0.26), ("up", 0.48, 0.16, 0.26, 0.26)]


def card(region, x, width=50):
    return {"regionId": region, "box": {"x": x, "y": 200, "width": width, "height": 70}, "locatorConfidence": 0.9}


def regions_of(items):
    return [it["regionId"] for it in items]


def test_a_play_straddling_the_overlap_goes_to_one_seat_as_a_whole():
    # 右边玩家的一手牌：前 3 张落在重叠处（按优先级被算给了左框），后 3 张在右框
    play = [card("down", 930 + 30 * i) for i in range(3)] + [card("up", 1020 + 30 * i) for i in range(3)]
    assert regions_of(assign_overlapping_regions(play, ROIS, W)) == ["up"] * 6


def test_two_separate_plays_each_keep_their_own_region():
    left = [card("down", 560 + 28 * i) for i in range(4)]
    right = [card("up", 1100 + 28 * i) for i in range(3)]
    out = assign_overlapping_regions(left + right, ROIS, W)
    assert regions_of(out) == ["down"] * 4 + ["up"] * 3


def test_a_left_play_reaching_into_the_overlap_stays_left():
    play = [card("down", 600 + 30 * i) for i in range(5)] + [card("up", 930, 50)]
    # 最后一张在重叠处被算给右框，但和前面的牌连成一手，中心更靠左框
    assert regions_of(assign_overlapping_regions(play, ROIS, W)) == ["down"] * 6


def test_regions_that_do_not_overlap_are_left_alone_and_input_is_not_mutated():
    far = [("hand", 0.1, 0.6, 0.8, 0.3), ("bottom", 0.54, 0.01, 0.09, 0.1)]
    items = [card("hand", 300), card("bottom", 1050)]
    out = assign_overlapping_regions(items, far, W)
    assert regions_of(out) == ["hand", "bottom"]
    mixed = [card("down", 930)]
    assign_overlapping_regions(mixed, ROIS, W)
    assert mixed[0]["regionId"] == "down"
