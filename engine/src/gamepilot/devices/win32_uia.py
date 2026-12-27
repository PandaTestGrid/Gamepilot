"""Windows UI Automation 语义操作（`strategy=uia` 的桌面应用模式）。

只在 Windows 上可用；依赖可选的 `comtypes`（Windows 平台依赖）。拿不到 UI Automation
或目标控件没有语义模式时返回 False，由控制器回退到原来的窗口消息 / SendInput。
"""

from __future__ import annotations

import importlib
import logging
import sys
import threading
import time
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger("gamepilot.devices.win32_uia")

_UIA_EDIT_CONTROL_TYPE = 50004

# UIA pattern ids（标准常量；用 getattr 兜底，避免生成模块版本差异）
_INVOKE_PATTERN = ("UIA_InvokePatternId", 10000)
_VALUE_PATTERN = ("UIA_ValuePatternId", 10002)
_EXPAND_COLLAPSE_PATTERN = ("UIA_ExpandCollapsePatternId", 10005)
_SELECTION_ITEM_PATTERN = ("UIA_SelectionItemPatternId", 10010)
_TOGGLE_PATTERN = ("UIA_TogglePatternId", 10015)

_CONTROL_TYPES = {
    50000: "button",
    50001: "calendar",
    50002: "checkbox",
    50003: "combobox",
    50004: "edit",
    50005: "link",
    50007: "listitem",
    50009: "menu",
    50011: "menuitem",
    50013: "radio",
    50015: "slider",
    50016: "spinner",
    50018: "tab",
    50019: "tabitem",
    50020: "text",
    50029: "dataitem",
    50030: "document",
    50031: "splitbutton",
    50024: "treeitem",
}

_INTERACTIVE_ROLES = {role for number, role in _CONTROL_TYPES.items() if number != 50020}

_local = threading.local()


@dataclass(frozen=True)
class UiaElement:
    control_type: int
    name: str
    automation_id: str
    left: float
    top: float
    right: float
    bottom: float
    enabled: bool
    offscreen: bool
    password: bool
    element: Any = field(repr=False, compare=False)

    @property
    def area(self) -> float:
        return max(0.0, self.right - self.left) * max(0.0, self.bottom - self.top)

    def contains(self, x: float, y: float) -> bool:
        return self.left <= x <= self.right and self.top <= y <= self.bottom


def _automation() -> tuple[Any, Any] | None:
    """当前线程的 IUIAutomation 实例与生成模块（COM 对象不跨线程共享）。"""
    if sys.platform != "win32":
        return None
    if hasattr(_local, "uia"):
        cached: tuple[Any, Any] | None = _local.uia
        return cached
    try:
        import comtypes.client

        comtypes.client.GetModule("UIAutomationCore.dll")
        uia_mod = importlib.import_module("comtypes.gen.UIAutomationClient")

        automation = comtypes.client.CreateObject(uia_mod.CUIAutomation, interface=uia_mod.IUIAutomation)
    except Exception as exc:
        logger.debug("UI Automation 不可用: %s", exc)
        _local.uia = None
        return None
    pair: tuple[Any, Any] = (automation, uia_mod)
    _local.uia = pair
    return pair


def _pattern_id(uia_mod: Any, constant: tuple[str, int]) -> int:
    return int(getattr(uia_mod, constant[0], constant[1]))


def _pattern(uia_mod: Any, element: Any, constant: tuple[str, int], interface: str) -> Any:
    try:
        unknown = element.GetCurrentPattern(_pattern_id(uia_mod, constant))
    except Exception:
        return None
    if unknown is None:
        return None
    try:
        interface_type = getattr(uia_mod, interface)
        return unknown.QueryInterface(interface_type)
    except Exception:
        return None


def _read_element(element: Any) -> UiaElement | None:
    try:
        rect = element.CurrentBoundingRectangle
        left, top, right, bottom = (
            float(rect.left),
            float(rect.top),
            float(rect.right),
            float(rect.bottom),
        )
        if right <= left or bottom <= top:
            return None
        return UiaElement(
            control_type=int(element.CurrentControlType),
            name=str(element.CurrentName or ""),
            automation_id=str(element.CurrentAutomationId or ""),
            left=left,
            top=top,
            right=right,
            bottom=bottom,
            enabled=bool(element.CurrentIsEnabled),
            offscreen=bool(element.CurrentIsOffscreen),
            password=bool(element.CurrentIsPassword),
            element=element,
        )
    except Exception:
        return None


def enumerate_elements(hwnd: int, *, max_nodes: int = 2000) -> list[UiaElement]:
    """目标窗口子树里的可见元素（带屏幕矩形；不读 Value）。"""
    found = _automation()
    if found is None:
        return []
    automation, uia_mod = found
    try:
        root = automation.ElementFromHandle(hwnd)
        if root is None:
            return []
        array = root.FindAll(uia_mod.TreeScope_Subtree, automation.CreateTrueCondition())
        count = min(int(array.Length), max_nodes)
    except Exception as exc:
        logger.debug("枚举 UIA 元素失败: %s", exc)
        return []
    out: list[UiaElement] = []
    for index in range(count):
        try:
            element = array.GetElement(index)
        except Exception:
            continue
        info = _read_element(element)
        if info is not None:
            out.append(info)
    return out


def snapshot_elements(
    hwnd: int,
    *,
    origin_x: float,
    origin_y: float,
    width: float,
    height: float,
    max_elements: int = 100,
) -> list[dict[str, Any]]:
    """Agent-friendly controls with window-normalized centers; never reads input values."""
    if width <= 0 or height <= 0:
        return []
    controls: list[dict[str, Any]] = []
    for item in enumerate_elements(hwnd):
        if not item.enabled or item.offscreen or item.area <= 0:
            continue
        role = _CONTROL_TYPES.get(item.control_type)
        name = " ".join(item.name.split()).strip()[:160]
        automation_id = item.automation_id.strip()[:120]
        if role is None or (not name and not automation_id):
            continue
        if role == "text" and (not name or len(name) > 160):
            continue
        center_x = (item.left + item.right) / 2
        center_y = (item.top + item.bottom) / 2
        entry: dict[str, Any] = {
            "role": role,
            "interactive": role in _INTERACTIVE_ROLES,
            "x": round(max(0.0, min(1.0, (center_x - origin_x) / width)), 4),
            "y": round(max(0.0, min(1.0, (center_y - origin_y) / height)), 4),
            "width": round(max(0.0, min(1.0, (item.right - item.left) / width)), 4),
            "height": round(max(0.0, min(1.0, (item.bottom - item.top) / height)), 4),
        }
        if name:
            entry["name"] = name
        if automation_id:
            entry["id"] = automation_id
        if item.password:
            entry["password"] = True
            entry.pop("name", None)
        controls.append(entry)
    controls.sort(key=lambda item: (not bool(item["interactive"]), 0 if "name" in item else 1))
    return controls[:max(0, max_elements)]


def _click_element(uia_mod: Any, item: UiaElement) -> bool:
    element = item.element
    for constant, interface, action in (
        (_INVOKE_PATTERN, "IUIAutomationInvokePattern", "invoke"),
        (_TOGGLE_PATTERN, "IUIAutomationTogglePattern", "toggle"),
        (_SELECTION_ITEM_PATTERN, "IUIAutomationSelectionItemPattern", "select"),
        (_EXPAND_COLLAPSE_PATTERN, "IUIAutomationExpandCollapsePattern", "expand"),
    ):
        pattern = _pattern(uia_mod, element, constant, interface)
        if pattern is None:
            continue
        try:
            if action == "invoke":
                pattern.Invoke()
            elif action == "toggle":
                pattern.Toggle()
            elif action == "select":
                pattern.Select()
            else:
                state = int(pattern.CurrentExpandCollapseState)
                if state == 0:
                    pattern.Expand()
                elif state == 1:
                    pattern.Collapse()
                else:
                    continue
            return True
        except Exception as exc:
            logger.debug("UIA 元素动作失败（继续找下一个）: %s", exc)
    if item.control_type == _UIA_EDIT_CONTROL_TYPE:
        try:
            element.SetFocus()
            return True
        except Exception as exc:
            logger.debug("UIA 聚焦输入框失败: %s", exc)
    return False


def click_point(hwnd: int, *, screen_x: float, screen_y: float) -> bool:
    """按坐标找目标窗口里最小的可操作元素并执行语义动作；找不到返回 False。"""
    found = _automation()
    if found is None:
        return False
    _, uia_mod = found
    candidates = [
        item
        for item in enumerate_elements(hwnd)
        if item.enabled and not item.offscreen and item.contains(screen_x, screen_y)
    ]
    candidates.sort(key=lambda item: item.area)
    return any(_click_element(uia_mod, item) for item in candidates)


def _normalize_text(value: str) -> str:
    return value.replace("\r\n", "\n").replace("\r", "\n").replace("\u00a0", " ")


def _belongs_to_window(automation: Any, element: Any, hwnd: int) -> bool:
    """尽量确认焦点元素属于绑定窗口；拿不到父链信息时不阻止（按进程校验兜底）。"""
    try:
        walker = automation.ControlViewWalker
        current = element
        for _ in range(8):
            if int(current.CurrentNativeWindowHandle) == hwnd:
                return True
            parent = walker.GetParentElement(current)
            if parent is None:
                break
            current = parent
    except Exception:
        return True
    return False


def type_text(hwnd: int, pid: int, text: str, *, secure_guard: bool = True) -> bool:
    """把文字追加到目标进程当前聚焦的输入框（ValuePattern）；不安全回退时返回 False。"""
    if not text:
        return False
    found = _automation()
    if found is None:
        return False
    automation, uia_mod = found
    try:
        focused = automation.GetFocusedElement()
        if focused is None or int(focused.CurrentProcessId) != pid:
            return False
        if not _belongs_to_window(automation, focused, hwnd):
            return False
        if bool(focused.CurrentIsPassword):
            if secure_guard:
                raise RuntimeError("目标输入框是密码/安全字段，已拒绝输入")
            return False
        if int(focused.CurrentControlType) != _UIA_EDIT_CONTROL_TYPE:
            return False
        pattern = _pattern(uia_mod, focused, _VALUE_PATTERN, "IUIAutomationValuePattern")
        if pattern is None or bool(pattern.CurrentIsReadOnly):
            return False
        before = str(pattern.CurrentValue or "")
        next_value = before + text
        pattern.SetValue(next_value)
        deadline = time.monotonic() + 0.2
        while True:
            after = str(pattern.CurrentValue or "")
            if _normalize_text(after) == _normalize_text(next_value):
                return True
            if time.monotonic() >= deadline:
                break
            time.sleep(0.01)
        raise RuntimeError(
            "UIA 文本写入未通过回读校验；为避免重复输入已停止（可改用前台输入）"
        )
    except RuntimeError:
        raise
    except Exception as exc:
        logger.debug("UIA 文本输入失败（回退键盘事件）: %s", exc)
        return False
