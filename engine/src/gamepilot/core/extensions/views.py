"""宿主可直接渲染的内置面板视图注册表。"""

from __future__ import annotations

HOST_PANEL_VIEWS = frozenset(
    {
        "douzero.assistant.v1",
        "pikafish.assistant.v1",
        "gomoku.assistant.v1",
        "go.assistant.v1",
        "perfdeck.perf.v1",
    }
)
