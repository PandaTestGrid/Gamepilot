"""core 的端口契约：设备控制器抽象、按键集合与触控入参校验。

`core/` 是纯逻辑层（见 docs/CONVENTIONS.md §1 R1/R2），不允许 import `devices/`。
但两套执行器（`state_machine` / `flow_engine`）与 DSL 校验（`actions`）确实需要
「设备能做什么」的**端口契约**，不是具体平台实现。把它们放在这里：

- `Controller`：设备控制器的抽象基类（连接 / 截图 / 归一化输入 / 生命周期）；
- `SUPPORTED_KEYS` / `GAME_KEYS` / `ACTION_KEYS`：手控键与键盘动作的合法键集合；
- `validate_touch_*` / `normalize_touch_point`：多指入参与坐标的公共校验。

`devices/base.py` 会从这里重新导出这些名字，历史 import 路径保持可用。
"""

from __future__ import annotations

import abc
import math
from typing import cast

import numpy as np

from .bezier_trajectory import TouchFn, play_swipe_path, play_tap, resolve_swipe_points
from .geometry import Size

# 手动控制支持的功能键（引擎与界面共用这一份定义）
SUPPORTED_KEYS: frozenset[str] = frozenset(
    {"back", "home", "recents", "power", "volume_up", "volume_down", "enter", "delete"}
)

# Windows 窗口游戏里常用的键盘按键（动作 `key` 的 value 允许这些）。
# Android/iOS 控制器运行时遇到不认识的键会明确报「不支持的按键」，不会静默。
GAME_KEYS: frozenset[str] = frozenset(
    {
        *"abcdefghijklmnopqrstuvwxyz",
        *"0123456789",
        "space",
        "enter",
        "escape",
        "tab",
        "backspace",
        "delete",
        "shift",
        "ctrl",
        "alt",
        "home",
        "end",
        "pageup",
        "pagedown",
        "insert",
        "left",
        "up",
        "right",
        "down",
        *(f"f{index}" for index in range(1, 13)),
    }
)
# 工作流 `key` 动作保存/加载时允许的按键全集（具体设备不支持的在运行时报错）
ACTION_KEYS: frozenset[str] = SUPPORTED_KEYS | GAME_KEYS


class Controller(abc.ABC):
    """设备控制器：截图 + 输入 + 生命周期。所有坐标都是归一化坐标。"""

    scheme: str = ""
    description: str = ""

    def __init__(self, device_id: str, **options: object) -> None:
        self.device_id = device_id
        self.options = dict(options)
        self._connected = False

    # ---------- 生命周期 ----------

    @abc.abstractmethod
    def connect(self) -> None: ...

    def close(self) -> None:
        self._connected = False

    def is_alive(self) -> bool:
        return self._connected

    @property
    def display_name(self) -> str:
        """给界面显示的名字（iOS 的"型号 (iOS 版本)"、macOS 的窗口标题）。

        默认空字符串 = 用设备列表里扫描到的名字。
        """
        return ""

    @property
    def preferred_fps(self) -> float:
        """引擎截图/识别循环的目标帧率（0 = 用会话默认 8fps）。

        抓图很快的设备（例如 WGC 抓 Windows 窗口，单帧 3ms）不需要被 8fps 卡住：
        覆盖这个属性，会话层会用它作为循环上限；界面要多少帧仍由 `device.stream` 决定。
        """
        return 0.0

    # ---------- 能力 ----------

    @property
    @abc.abstractmethod
    def resolution(self) -> Size: ...

    @abc.abstractmethod
    def screenshot(self) -> np.ndarray:
        """返回 BGR uint8 ndarray。"""

    @property
    def max_touch_points(self) -> int:
        """显式 owner 隔离多指能力；0 表示不支持，不影响旧单指 touch。"""
        return 0

    def touch_down(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持多指触控")

    def touch_move(self, x: float, y: float, *, pointer_id: int, owner: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持多指触控")

    def touch_up(self, *, pointer_id: int, owner: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持多指触控")

    def release_touches(self, *, owner: str | None = None) -> None:
        """释放指定运行实例的触点；None 只用于设备级关闭/全局清理。"""
        return None

    # ---------- 输入（归一化坐标） ----------

    def _touch_channel(self, action: str) -> TouchFn:
        """取实时触控通道；没有 `touch` 实现的控制器保持原来的 NotImplementedError 语义。"""
        touch = getattr(self, "touch", None)
        if touch is None:
            raise NotImplementedError(f"{type(self).__name__} 不支持 {action}")
        return cast(TouchFn, touch)

    def click(
        self,
        x: float,
        y: float,
        duration: float = 0.05,
        path: list[tuple[float, float]] | None = None,
    ) -> None:
        """默认点击：走实时触控通道（down → 可选微移 → up）。

        各平台只需实现 `touch()`，不必再抄一遍这套时序。
        """
        play_tap(self._touch_channel("click"), (x, y), duration, path)

    def swipe(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        duration: float = 0.3,
        path: list[tuple[float, float]] | None = None,
    ) -> None:
        """默认滑动：实时触控逐点 down → move… → up（已给 path 就直接用）。"""
        play_swipe_path(
            self._touch_channel("swipe"),
            resolve_swipe_points((x1, y1), (x2, y2), duration, path),
            duration,
        )

    def key(self, name: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持 key")

    def press(self, name: str) -> None:
        """按功能键。合法的键名见 `SUPPORTED_KEYS`，各实现自己映射到 keycode。"""
        self.key(name)

    def text(self, value: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持 text")

    def launch_app(self, identifier: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持启动应用（当前驱动未实现应用生命周期控制）")

    def stop_app(self, identifier: str) -> None:
        raise NotImplementedError(f"{type(self).__name__} 不支持停止应用（当前驱动未实现应用生命周期控制）")

    def shell(self, command: str) -> str:
        raise NotImplementedError(f"{type(self).__name__} 不支持 shell")

    def to_dict(self) -> dict[str, object]:
        return {
            "id": self.device_id,
            "scheme": type(self).__name__,
            "connected": self._connected,
            "resolution": list(self.resolution) if self._connected else None,
            "capabilities": {"multiTouch": self.max_touch_points > 1, "maxTouchPoints": self.max_touch_points},
        }


def validate_touch_identity(pointer_id: int, owner: str) -> None:
    if isinstance(pointer_id, bool) or not isinstance(pointer_id, int) or not 1 <= pointer_id <= 10:
        raise ValueError(f"pointer_id 必须是 1..10 的整数，收到 {pointer_id!r} ({type(pointer_id).__name__})")
    validate_touch_owner(owner)


def validate_touch_owner(owner: str) -> None:
    if not isinstance(owner, str) or not owner.strip():
        raise ValueError("owner 必须是非空的运行实例字符串")


def normalize_touch_point(x: float, y: float) -> tuple[float, float]:
    if (
        isinstance(x, bool)
        or isinstance(y, bool)
        or not isinstance(x, (int, float))
        or not isinstance(y, (int, float))
        or not math.isfinite(x)
        or not math.isfinite(y)
    ):
        raise ValueError("触控坐标必须是有限数字")
    return min(1.0, max(0.0, x)), min(1.0, max(0.0, y))
