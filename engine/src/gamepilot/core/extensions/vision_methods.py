"""扩展 ``vision.*`` 方法白名单的唯一来源：manager、rpc/extensions、newvision 都只读这里的常量。"""

from __future__ import annotations

#: 扩展可调用的全部视觉方法（权限 ``vision.read``）。
VISION_METHODS: frozenset[str] = frozenset(
    {
        "vision.models",
        "vision.devices",
        "vision.capture",
        "vision.detect",
        "vision.matchTemplates",
        "vision.chess",
        "vision.gomoku",
        "vision.go",
        "vision.detectClassify",
        "vision.classify",
    }
)

#: 昂贵调用：每个扩展同一时刻只允许一个（其余直接报忙）；两个列表方法不在其中。
VISION_EXPENSIVE: frozenset[str] = frozenset(
    {
        "vision.capture",
        "vision.detect",
        "vision.matchTemplates",
        "vision.chess",
        "vision.gomoku",
        "vision.go",
        "vision.detectClassify",
        "vision.classify",
    }
)
