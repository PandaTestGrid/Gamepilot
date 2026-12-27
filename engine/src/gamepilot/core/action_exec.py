"""设备动作执行（双引擎共用）：把「已解析好的动作 + 落点」真正发到 controller 上。

这里是从 `bezier_trajectory.py` 迁出的**执行层**（tap / swipe / drag / 取消语义），
外加两个引擎共用的 `perform_taps` / `perform_swipe`：

- `state_machine.Engine._execute`（legacy 图模式）与
  `flow_engine.FlowEngine._perform_guarded`（步骤链）都走这里发输入；
- 等待 / 重试 / 相位 / 事件 / 统计等**引擎语义留在各自引擎**，不搬进来
  （两套引擎的时序本质不同，抽象到一起会把两种等待糊成一种）；
- 落点解析在 `core/action_target.py`，这里只收「点已经算好」之后的执行。

`bezier_trajectory.py` 顶部会重新导出本模块的名字，历史 `from .bezier_trajectory
import execute_swipe` 路径保持可用；本模块对 bezier 的依赖放在函数内部延迟导入，
避免两个模块在导入期互相依赖。
"""

from __future__ import annotations

import logging
import math
import random
import threading
import time
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .actions import Action
    from .bezier_trajectory import Point, TouchFn
    from .ports import Controller

logger = logging.getLogger(__name__)


class ActionDeferredError(RuntimeError):
    """输入通道暂被手动手势占用：下一帧重新感知后再尝试，不算失败。"""


class ActionCancelledError(RuntimeError):
    """协作取消：不是设备失败，调用方不应重试或继续发送输入。"""


def _check_cancelled(cancel_event: threading.Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise ActionCancelledError("设备动作已取消")


def _wait(seconds: float, cancel_event: threading.Event | None) -> None:
    if cancel_event is None:
        time.sleep(seconds)
    elif cancel_event.wait(seconds):
        raise ActionCancelledError("设备动作已取消")


def play_swipe_path(
    touch: TouchFn,
    points: Sequence[Point],
    duration: float,
    hold: float = 0.0,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    """逐点注入 `down → move… → up`。

    时序**按弧长分配**而不是每段均分：曲线采样点常在拐弯处变密，均分会让拐弯处莫名变慢。
    `hold` 是抬手前的按住时长（摇杆"推住"就靠它）。
    """
    from .bezier_trajectory import _resample_uniform

    _check_cancelled(cancel_event)
    if not points:
        return
    points = list(points)
    duration = max(0.05, duration)
    if len(points) == 1:
        play_tap(touch, points[0], duration + max(0.0, hold), cancel_event=cancel_event)
        return
    # 每段至少 2ms，点数超过这个预算就先按弧长降采样（形状不变，采样变稀）
    budget = max(2, int(duration / 0.002) + 1)
    if len(points) > budget:
        points = _resample_uniform(points, budget)
    segments = [
        math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1])
        for index in range(1, len(points))
    ]
    total = sum(segments)
    per_unit = duration / total if total > 1e-9 else 0.0
    _check_cancelled(cancel_event)
    last = points[0]
    try:
        touch("down", last[0], last[1])
        for index, point in enumerate(points[1:], start=1):
            _check_cancelled(cancel_event)
            last = point
            touch("move", point[0], point[1])
            _wait(segments[index - 1] * per_unit if total > 1e-9 else duration / (len(points) - 1), cancel_event)
        if hold > 0:
            _wait(hold, cancel_event)
        _check_cancelled(cancel_event)
    finally:
        touch("up", last[0], last[1])


def execute_drag(
    # 低层执行函数按鸭子类型收 controller：ports.Controller 自己也会调它们，
    # 同时测试/旧实现里的轻量假控制器不必继承 Controller。
    controller: object,
    points: Sequence[Point],
    duration: float,
    hold_ms: int = 0,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    """按显式轨迹连续拖动（连续滑动 / 摇杆）。

    优先走实时触控通道（`controller.touch`：scrcpy/HID/CGEvent），这样"按住"是真的按住；
    只有合成通道的设备退回一次 `swipe(path=…)`，按住时间会被并进滑动时长（并告警）。
    """
    from .bezier_trajectory import normalize_path

    _check_cancelled(cancel_event)
    normalized = normalize_path(list(points)) or list(points)
    if len(normalized) < 2:
        raise ValueError("连续滑动至少需要两个轨迹点")
    duration = max(0.05, duration)
    hold = max(0, hold_ms) / 1000.0
    touch = getattr(controller, "touch", None)
    if callable(touch):
        play_swipe_path(touch, normalized, duration, hold, cancel_event=cancel_event)
        return
    swipe = getattr(controller, "swipe", None)
    if not callable(swipe):
        raise RuntimeError("这个设备不支持滑动")
    if hold > 0:
        logger.warning("设备没有实时触控通道，hold_ms 被并入滑动时长（不是真按住）")
    start, end = normalized[0], normalized[-1]
    kwargs: dict[str, Any] = {"duration": duration + hold, "path": list(normalized)}
    _check_cancelled(cancel_event)
    try:
        swipe(start[0], start[1], end[0], end[1], **kwargs)
    except TypeError:
        _check_cancelled(cancel_event)
        swipe(start[0], start[1], end[0], end[1], duration=duration + hold)
    _check_cancelled(cancel_event)


def apply_controller_swipe(
    controller: object,
    start: Point,
    end: Point,
    duration: float,
    path: Sequence[Point] | None,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    _check_cancelled(cancel_event)
    swipe = getattr(controller, "swipe", None)
    if not callable(swipe):
        raise RuntimeError("这个设备不支持滑动")
    duration = max(0.05, duration)
    kwargs: dict[str, Any] = {"duration": duration}
    if path:
        kwargs["path"] = list(path)
    try:
        swipe(start[0], start[1], end[0], end[1], **kwargs)
    except TypeError:
        _check_cancelled(cancel_event)
        swipe(start[0], start[1], end[0], end[1], duration=duration)
    _check_cancelled(cancel_event)


def execute_swipe(
    controller: object,
    start: Point,
    end: Point,
    duration: float,
    spec: dict[str, Any] | None = None,
    defaults: dict[str, Any] | None = None,
    *,
    path: object | None = None,
    hold_ms: int = 0,
    cancel_event: threading.Event | None = None,
) -> None:
    """一次滑动；可选取消信号优先使用实时 touch，合成调用只能在返回后检查取消。"""
    from .bezier_trajectory import (
        generate_swipe_track,
        normalize_path,
        resolve_swipe_bezier,
        resolve_swipe_points,
    )

    _check_cancelled(cancel_event)
    explicit = normalize_path(path)
    if explicit is not None:
        execute_drag(controller, explicit, duration, hold_ms, cancel_event=cancel_event)
        return
    cfg = resolve_swipe_bezier(spec, defaults)
    track = generate_swipe_track(start, end, duration=duration, config=cfg) if cfg.enabled else None
    if hold_ms > 0 or (cancel_event is not None and callable(getattr(controller, "touch", None))):
        # 可取消路径不能困在同步 controller.swipe 内；无取消信号仍沿用原分发方式。
        points = track or ([start, end] if cancel_event is None else resolve_swipe_points(start, end, duration, None))
        execute_drag(controller, points, duration, hold_ms, cancel_event=cancel_event)
        return
    apply_controller_swipe(controller, start, end, duration, track, cancel_event=cancel_event)


def play_tap(
    touch: TouchFn,
    point: Point,
    duration: float,
    path: Sequence[Point] | None = None,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    """scrcpy / HID 点击：down →（可选微移）→ up，不用 adb/WDA。"""
    _check_cancelled(cancel_event)
    if path and len(path) >= 2:
        play_swipe_path(touch, path, duration, cancel_event=cancel_event)
        return
    try:
        touch("down", point[0], point[1])
        _wait(max(0.01, duration), cancel_event)
        _check_cancelled(cancel_event)
    finally:
        touch("up", point[0], point[1])


def apply_controller_click(
    controller: object,
    point: Point,
    duration: float,
    path: Sequence[Point] | None,
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    _check_cancelled(cancel_event)
    touch = getattr(controller, "touch", None)
    semantic = getattr(controller, "semantic_click", None)
    if cancel_event is not None and callable(touch) and callable(semantic):
        # 桌面应用模式（UIA/AX）等语义点击：处理了就不发坐标触控；没命中再走原路径。
        try:
            handled = semantic(point[0], point[1], duration, path)
        except TypeError:
            handled = semantic(point[0], point[1])
        if handled:
            _check_cancelled(cancel_event)
            return
    if cancel_event is not None and callable(touch):
        play_tap(touch, point, duration, path, cancel_event=cancel_event)
        return
    click = getattr(controller, "click", None)
    if not callable(click):
        raise RuntimeError("这个设备不支持点击")
    duration = max(0.01, duration)
    kwargs: dict[str, Any] = {"duration": duration}
    if path:
        kwargs["path"] = list(path)
    try:
        click(point[0], point[1], **kwargs)
    except TypeError:
        _check_cancelled(cancel_event)
        click(point[0], point[1])
    _check_cancelled(cancel_event)


def execute_tap(
    controller: object,
    point: Point,
    spec: dict[str, Any] | None = None,
    defaults: dict[str, Any] | None = None,
    *,
    duration_ms: int | None = None,
    count: int = 1,
    cancel_event: threading.Event | None = None,
) -> None:
    from .bezier_trajectory import apply_point_jitter, generate_tap_track, resolve_click_human

    _check_cancelled(cancel_event)
    cfg = resolve_click_human(spec, defaults)
    landed = apply_point_jitter(point, cfg.jitter_px)
    hold_ms = duration_ms if duration_ms is not None else cfg.duration_ms
    hold_ms = max(10, hold_ms)
    if cfg.delay_jitter_ms > 0:
        hold_ms = max(10, round(hold_ms + random.uniform(-cfg.delay_jitter_ms, cfg.delay_jitter_ms)))
    duration = hold_ms / 1000.0
    path = generate_tap_track(landed, duration=duration, micro_px=cfg.micro_px) if cfg.micro_px > 0 else None
    gap = max(0.03, min(0.08, duration))
    for index in range(max(1, count)):
        _check_cancelled(cancel_event)
        apply_controller_click(controller, landed, duration, path, cancel_event=cancel_event)
        if index + 1 < count:
            _wait(gap, cancel_event)


# --------------------------------------------------------------------------- #
# 引擎共用的「纯执行」入口：落点/动作语义由调用方解析，这里只发输入。
# --------------------------------------------------------------------------- #


def perform_taps(
    controller: Controller,
    points: Sequence[Point],
    action: Action,
    spec: dict[str, Any],
    defaults: dict[str, Any],
    *,
    cancel_event: threading.Event | None = None,
    between_points: Callable[[float], object] | None = None,
) -> int:
    """click / double_click / long_press 的全部候选；返回实际点击次数（stats 用）。"""
    performed = 0
    for point in points:
        _check_cancelled(cancel_event)
        if action.type == "long_press":
            execute_tap(
                controller,
                point,
                spec,
                defaults,
                duration_ms=max(50, action.duration_ms),
                cancel_event=cancel_event,
            )
        elif action.type == "double_click":
            execute_tap(controller, point, spec, defaults, count=2, cancel_event=cancel_event)
        else:
            execute_tap(controller, point, spec, defaults, cancel_event=cancel_event)
        performed += 1
        if len(points) > 1 and between_points is not None:
            between_points(0.12)
    return performed


def perform_swipe(
    controller: Controller,
    start: Point,
    end: Point,
    action: Action,
    spec: dict[str, Any],
    defaults: dict[str, Any],
    *,
    cancel_event: threading.Event | None = None,
) -> None:
    """滑动（起点/终点已解析）；duration/path/hold 语义与两个引擎的旧行为一致。"""
    execute_swipe(
        controller,
        start,
        end,
        max(0.05, action.duration_ms / 1000.0),
        spec,
        defaults,
        path=action.path,
        hold_ms=action.hold_ms,
        cancel_event=cancel_event,
    )


def press(controller: Controller, name: str) -> None:
    """功能键：优先用控制器的 press（scrcpy 控制通道），否则回退 key。"""
    press_method = getattr(controller, "press", None)
    if callable(press_method):
        press_method(name)
    else:
        controller.key(name)
