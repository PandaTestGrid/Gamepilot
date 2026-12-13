"""Adapt owner-scoped replay contacts to the existing single-touch iOS HID path."""

from __future__ import annotations

from typing import Any


class IosRealtimeTouch:
    max_touch_points = 1

    def __init__(self, controller: Any) -> None:
        self.controller = controller
        self._contact: tuple[int, str, float, float] | None = None

    def touch_down(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        if self._contact is not None:
            raise ValueError("iOS 当前仅支持单指回放")
        # Retain uncertain writes so release can still attempt an UP.
        self._contact = (pointer_id, owner, x, y)
        self.controller.touch("down", x, y)

    def touch_move(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        self._require_contact(pointer_id, owner)
        self._contact = (pointer_id, owner, x, y)
        self.controller.touch("move", x, y)

    def touch_up(self, *, pointer_id: int, owner: str) -> None:
        _, _, x, y = self._require_contact(pointer_id, owner)
        self.controller.touch("up", x, y)
        self._contact = None

    def _require_contact(self, pointer_id: int, owner: str) -> tuple[int, str, float, float]:
        if self._contact is None or self._contact[:2] != (pointer_id, owner):
            raise ValueError("触点不属于当前 owner")
        return self._contact
