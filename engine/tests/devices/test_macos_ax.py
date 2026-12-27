"""macOS 辅助功能增强：AX 聚焦/输入/回读校验与安全字段拒绝（不依赖真实 macOS）。"""

from __future__ import annotations

from typing import Any

import pytest

from gamepilot.devices import macos
from gamepilot.devices.macos import (
    MacWindow,
    MacWindowController,
    did_ax_insert,
    is_secure_field,
    is_text_field,
    normalize_ax_text,
)


def test_secure_and_text_field_classification() -> None:
    assert is_secure_field("AXTextField", "AXSecureTextField") is True
    assert is_secure_field("AXTextField", "") is False
    assert is_text_field("AXTextField", "") is True
    assert is_text_field("AXTextArea", "") is True
    assert is_text_field("AXButton", "") is False
    assert is_text_field("AXTextField", "AXSecureTextField") is False


def test_did_ax_insert_handles_normalization_and_occurrence_count() -> None:
    assert normalize_ax_text("a\r\nb\u00a0c") == "a\nb c"
    assert did_ax_insert("好", "hi", "hi好", require_count_increase=True) is True
    assert did_ax_insert("好", "好好", "好好好", require_count_increase=True) is True
    assert did_ax_insert("好", "你好", "你好", require_count_increase=True) is False
    assert did_ax_insert("好", "hi", "hi", require_count_increase=False) is False


class FakeElement:
    def __init__(
        self,
        pid: int,
        role: str,
        *,
        subrole: str = "",
        value: str = "",
        actions: tuple[str, ...] = (),
        parent: FakeElement | None = None,
        silent: bool = False,
    ) -> None:
        self.pid = pid
        self.role = role
        self.subrole = subrole
        self.value = value
        self.actions = actions
        self.parent = parent
        self.silent = silent
        self.focusable = True

    @property
    def settable_selected(self) -> bool:
        return not self.silent


class FakeAX:
    def __init__(self) -> None:
        self.focused: FakeElement | None = None
        self.at_position: FakeElement | None = None
        self.ops: list[tuple[Any, ...]] = []

    def AXIsProcessTrusted(self) -> bool:  # noqa: N802
        return True

    def AXUIElementCreateApplication(self, pid: int) -> tuple[str, int]:  # noqa: N802
        return ("app", pid)

    def AXUIElementCreateSystemWide(self) -> str:  # noqa: N802
        return "systemwide"

    def AXUIElementCopyAttributeValue(self, element: Any, attribute: str, _extra: Any) -> tuple[int, Any]:  # noqa: N802
        if isinstance(element, FakeElement):
            values = {
                "AXValue": element.value,
                "AXRole": element.role,
                "AXSubrole": element.subrole,
                "AXParent": element.parent,
            }
            if attribute in values:
                return (0, values[attribute])
            return (-25204, None)
        if isinstance(element, tuple) and element[0] == "app" and attribute == "AXFocusedUIElement":
            return (0, self.focused) if self.focused is not None else (-25204, None)
        return (-25204, None)

    def AXUIElementCopyActionNames(self, element: FakeElement, _extra: Any) -> tuple[int, list[str]]:  # noqa: N802
        return (0, list(element.actions))

    def AXUIElementPerformAction(self, element: FakeElement, action: str) -> int:  # noqa: N802
        self.ops.append(("perform", action))
        return 0 if action in element.actions else -25204

    def AXUIElementSetAttributeValue(self, element: FakeElement, attribute: str, value: Any) -> int:  # noqa: N802
        self.ops.append(("set", attribute, value))
        if attribute == "AXFocused":
            if not element.focusable:
                return -25205
            self.focused = element
            return 0
        if attribute == "AXSelectedText":
            if not element.settable_selected:
                return 0  # 模拟"设置成功但值没变"（回读会失败）
            element.value = element.value + str(value)
            return 0
        if attribute == "AXValue":
            if element.silent:
                return 0
            element.value = str(value)
            return 0
        return -25205

    def AXUIElementGetPid(self, element: FakeElement, _extra: Any) -> tuple[int, int]:  # noqa: N802
        return (0, element.pid)

    def AXUIElementCopyElementAtPosition(  # noqa: N802
        self, _systemwide: Any, _x: float, _y: float, _extra: Any
    ) -> tuple[int, Any]:
        if self.at_position is None:
            return (-25204, None)
        return (0, self.at_position)


def make_controller(*, secure_guard: bool = True) -> MacWindowController:
    window = MacWindow(
        handle=55,
        pid=300,
        app="Editor",
        title="文档",
        left=0.0,
        top=0.0,
        width=800.0,
        height=600.0,
    )
    controller = MacWindowController(window="55", secure_guard=secure_guard)
    controller._target = window
    controller._target_pid = 300
    controller._target_started_at = 1000.0
    return controller


def test_ax_type_inserts_text_and_verifies_value(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    field = FakeElement(300, "AXTextField", value="hi")
    ax.focused = field
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    assert make_controller()._ax_type("你好") is True
    assert field.value == "hi你好"
    assert ("set", "AXSelectedText", "你好") in ax.ops


def test_ax_type_refuses_secure_field_even_when_guard_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    ax.focused = FakeElement(300, "AXTextField", subrole="AXSecureTextField")
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    with pytest.raises(RuntimeError, match="密码"):
        make_controller()._ax_type("secret")

    assert not any(op[1] in ("AXSelectedText", "AXValue") for op in ax.ops)


def test_ax_type_secure_guard_can_be_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    ax.focused = FakeElement(300, "AXTextField", subrole="AXSecureTextField")
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    assert make_controller(secure_guard=False)._ax_type("secret") is False
    assert not any(op[1] in ("AXSelectedText", "AXValue") for op in ax.ops)


def test_ax_type_falls_back_for_non_text_field(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    ax.focused = FakeElement(300, "AXButton")
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    assert make_controller()._ax_type("你好") is False


def test_ax_type_does_not_mark_silent_write_as_success(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    field = FakeElement(300, "AXTextField", value="", silent=True)
    ax.focused = field
    monkeypatch.setattr(macos, "_ax", lambda: ax)
    ticks = iter([0.0, 0.0, 0.3, 0.3, 0.5, 0.6])
    monkeypatch.setattr(macos.time, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(macos.time, "sleep", lambda _seconds: None)

    with pytest.raises(RuntimeError, match="回读校验"):
        make_controller()._ax_type("你好")


def test_ax_confirm_calls_focused_action(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    ax.focused = FakeElement(300, "AXTextField", actions=("AXConfirm",))
    monkeypatch.setattr(macos, "_ax", lambda: ax)
    controller = make_controller()

    assert controller._ax_confirm("return") is True
    assert ("perform", "AXConfirm") in ax.ops
    assert controller._ax_confirm("escape") is False


def test_ax_press_rejects_element_from_other_process(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    ax.at_position = FakeElement(999, "AXButton", actions=("AXPress",))
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    assert make_controller()._ax_press(0.5, 0.5) is False
    assert not any(op[0] == "perform" for op in ax.ops)


def test_ax_press_focuses_text_field_instead_of_pressing(monkeypatch: pytest.MonkeyPatch) -> None:
    ax = FakeAX()
    field = FakeElement(300, "AXTextField", value="")
    ax.at_position = field
    monkeypatch.setattr(macos, "_ax", lambda: ax)

    assert make_controller()._ax_press(0.5, 0.5) is True
    assert ax.focused is field
    assert ("set", "AXFocused", True) in ax.ops
