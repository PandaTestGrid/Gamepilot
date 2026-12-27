"""Windows UIA 语义操作：点击选择、ValuePattern 输入与安全字段拒绝（不依赖真实桌面）。"""

# ruff: noqa: N802

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from gamepilot.devices import win32_uia as uia


class FakeUIA:
    UIA_InvokePatternId = 10000
    UIA_ValuePatternId = 10002
    UIA_ExpandCollapsePatternId = 10005
    UIA_SelectionItemPatternId = 10010
    UIA_TogglePatternId = 10015
    IUIAutomationInvokePattern = "invoke"
    IUIAutomationValuePattern = "value"
    IUIAutomationExpandCollapsePattern = "expand"
    IUIAutomationSelectionItemPattern = "select"
    IUIAutomationTogglePattern = "toggle"


class FakePattern:
    def __init__(self, log: list[Any], *, value: str = "", silent: bool = False) -> None:
        self.log = log
        self.CurrentValue = value
        self.CurrentIsReadOnly = False
        self.CurrentExpandCollapseState = 0
        self.silent = silent

    def QueryInterface(self, _interface: Any) -> FakePattern:
        return self

    def Invoke(self) -> None:
        self.log.append("invoke")

    def Toggle(self) -> None:
        self.log.append("toggle")

    def Select(self) -> None:
        self.log.append("select")

    def Expand(self) -> None:
        self.log.append("expand")

    def Collapse(self) -> None:
        self.log.append("collapse")

    def SetValue(self, value: str) -> None:
        self.log.append(("set", value))
        if not self.silent:
            self.CurrentValue = value


class FakeElement:
    def __init__(
        self,
        *,
        control_type: int = 50004,
        rect: tuple[float, float, float, float] = (0, 0, 100, 100),
        patterns: dict[int, FakePattern] | None = None,
        password: bool = False,
        name: str = "",
        automation_id: str = "",
        hwnd: int = 123,
        pid: int = 100,
    ) -> None:
        self.CurrentControlType = control_type
        self.CurrentName = name
        self.CurrentAutomationId = automation_id
        self.CurrentBoundingRectangle = SimpleNamespace(
            left=rect[0], top=rect[1], right=rect[2], bottom=rect[3]
        )
        self.CurrentIsEnabled = True
        self.CurrentIsOffscreen = False
        self.CurrentIsPassword = password
        self.CurrentNativeWindowHandle = hwnd
        self.CurrentProcessId = pid
        self.patterns = patterns or {}
        self.focused = False

    def GetCurrentPattern(self, pattern_id: int) -> FakePattern:
        if pattern_id not in self.patterns:
            raise RuntimeError("pattern not supported")
        return self.patterns[pattern_id]

    def SetFocus(self) -> None:
        self.focused = True


class FakeWalker:
    def GetParentElement(self, _element: Any) -> None:
        return None


class FakeAutomation:
    def __init__(self, focused: FakeElement | None = None) -> None:
        self.focused = focused
        self.ControlViewWalker = FakeWalker()

    def GetFocusedElement(self) -> FakeElement | None:
        return self.focused


def test_click_point_prefers_smallest_actionable_element(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[Any] = []
    pane = uia.UiaElement(
        control_type=50033,
        name="",
        automation_id="",
        left=0,
        top=0,
        right=200,
        bottom=200,
        enabled=True,
        offscreen=False,
        password=False,
        element=FakeElement(control_type=50033, rect=(0, 0, 200, 200)),
    )
    button = uia.UiaElement(
        control_type=50000,
        name="",
        automation_id="GoButton",
        left=40,
        top=40,
        right=90,
        bottom=70,
        enabled=True,
        offscreen=False,
        password=False,
        element=FakeElement(
            control_type=50000,
            rect=(40, 40, 90, 70),
            patterns={10000: FakePattern(log)},
            automation_id="GoButton",
        ),
    )
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(), FakeUIA))
    monkeypatch.setattr(uia, "enumerate_elements", lambda _hwnd: [pane, button])

    assert uia.click_point(123, screen_x=50, screen_y=50) is True
    assert log == ["invoke"]


def test_click_point_focuses_edit_control(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = FakeElement(control_type=50004, rect=(10, 10, 100, 40))
    field = uia.UiaElement(
        control_type=50004,
        name="",
        automation_id="",
        left=10,
        top=10,
        right=100,
        bottom=40,
        enabled=True,
        offscreen=False,
        password=False,
        element=raw,
    )
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(), FakeUIA))
    monkeypatch.setattr(uia, "enumerate_elements", lambda _hwnd: [field])

    assert uia.click_point(123, screen_x=50, screen_y=20) is True
    assert raw.focused is True


def test_snapshot_normalizes_controls_for_agent(monkeypatch: pytest.MonkeyPatch) -> None:
    elements = [
        uia.UiaElement(50020, "备注", "", 110, 60, 170, 80, True, False, False, FakeElement()),
        uia.UiaElement(50000, "发送", "", 140, 70, 180, 90, True, False, False, FakeElement()),
        uia.UiaElement(50004, "密码", "", 120, 60, 180, 80, True, False, True, FakeElement()),
        uia.UiaElement(50000, "隐藏", "", 140, 70, 180, 90, False, False, False, FakeElement()),
    ]
    monkeypatch.setattr(uia, "enumerate_elements", lambda _hwnd: elements)

    result = uia.snapshot_elements(123, origin_x=100, origin_y=50, width=200, height=100)

    assert result[0] == {
        "role": "button",
        "interactive": True,
        "x": 0.3,
        "y": 0.3,
        "width": 0.2,
        "height": 0.2,
        "name": "发送",
    }
    password = next(item for item in result if item["role"] == "edit")
    assert password["password"] is True and "name" not in password
    assert all(item.get("name") != "隐藏" for item in result)


def test_type_text_appends_and_verifies(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[Any] = []
    value_pattern = FakePattern(log, value="hi")
    field = FakeElement(patterns={10002: value_pattern})
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(field), FakeUIA))

    assert uia.type_text(123, 100, "你好") is True
    assert value_pattern.CurrentValue == "hi你好"
    assert log == [("set", "hi你好")]


def test_type_text_refuses_password_field(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[Any] = []
    value_pattern = FakePattern(log)
    field = FakeElement(patterns={10002: value_pattern}, password=True)
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(field), FakeUIA))

    with pytest.raises(RuntimeError, match="密码"):
        uia.type_text(123, 100, "secret")
    assert log == []
    assert uia.type_text(123, 100, "secret", secure_guard=False) is False


def test_type_text_skips_non_edit_and_other_process(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[Any] = []
    button = FakeElement(control_type=50000, patterns={10002: FakePattern(log)})
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(button), FakeUIA))
    assert uia.type_text(123, 100, "x") is False

    edit = FakeElement(patterns={10002: FakePattern(log)}, pid=999)
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(edit), FakeUIA))
    assert uia.type_text(123, 100, "x") is False


def test_type_text_rejects_silent_write(monkeypatch: pytest.MonkeyPatch) -> None:
    log: list[Any] = []
    value_pattern = FakePattern(log, value="", silent=True)
    field = FakeElement(patterns={10002: value_pattern})
    monkeypatch.setattr(uia, "_automation", lambda: (FakeAutomation(field), FakeUIA))
    ticks = iter([0.0, 0.3, 0.3])
    monkeypatch.setattr(uia.time, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(uia.time, "sleep", lambda _seconds: None)

    with pytest.raises(RuntimeError, match="回读校验"):
        uia.type_text(123, 100, "x")
