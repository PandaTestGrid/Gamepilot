"""相邻出牌区的框有重叠时，按「一手牌」整体归属，而不是按每张牌落在哪个框里。

上家和下家的出牌区在画面中间交界：右边玩家的一手长牌（比如顺子）会伸进左边框的右缘，左边玩家的牌也会伸进右边框。
逐区域裁图识别后，重叠处的牌按「靠前的区域优先」全算给前一个区域，同一手牌被拆成两半，两家各得半手，谁都不是合法牌型。

这里把相互重叠的区域里的牌按横向相邻聚成「一手」，每手整体归给中心离这手牌最近的区域。
纯函数，不碰设备与模型。
"""

from __future__ import annotations

from statistics import median

# 同一手牌相邻两张的间隙不超过这么多个牌宽（一手牌里的牌是叠着或贴着摆的）。
_GAP_IN_CARD_WIDTHS = 0.5


def _boxes_overlap(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> bool:
    return a[0] < b[0] + b[2] and b[0] < a[0] + a[2] and a[1] < b[1] + b[3] and b[1] < a[1] + a[3]


def _overlap_groups(rois: list[tuple[str, float, float, float, float]]) -> list[list[tuple[str, float, float, float, float]]]:
    """互相重叠的区域连成一组（并查集的朴素写法，区域最多 5 个）。"""
    groups: list[list[tuple[str, float, float, float, float]]] = []
    for roi in rois:
        touching = [g for g in groups if any(_boxes_overlap(roi[1:], other[1:]) for other in g)]
        merged = [roi]
        for group in touching:
            merged.extend(group)
            groups.remove(group)
        groups.append(merged)
    return [g for g in groups if len(g) > 1]


def assign_overlapping_regions(
    items: list[dict], rois: list[tuple[str, float, float, float, float]], frame_width: int
) -> list[dict]:
    """``items`` 是定位框（整帧像素坐标，含 ``regionId`` 与 ``box``）；返回改好归属的新列表（原列表不改）。"""
    result = [dict(item) for item in items]
    for group in _overlap_groups(rois):
        ids = {roi[0]: (roi[1] + roi[3] / 2) * frame_width for roi in group}
        members = sorted((it for it in result if it["regionId"] in ids), key=lambda it: it["box"]["x"])
        if len(members) < 2:
            continue
        width = median(it["box"]["width"] for it in members)
        clusters: list[list[dict]] = [[members[0]]]
        for item in members[1:]:
            previous = clusters[-1][-1]["box"]
            gap = item["box"]["x"] - (previous["x"] + previous["width"])
            if gap > _GAP_IN_CARD_WIDTHS * width:
                clusters.append([])
            clusters[-1].append(item)
        for cluster in clusters:
            centre = sum(it["box"]["x"] + it["box"]["width"] / 2 for it in cluster) / len(cluster)
            region = min(ids, key=lambda ident: abs(ids[ident] - centre))
            for item in cluster:
                item["regionId"] = region
    return result
