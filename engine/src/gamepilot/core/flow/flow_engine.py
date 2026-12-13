"""顺序执行 `graph.flow.steps` 的步骤链引擎。"""

from __future__ import annotations

import contextlib
import random
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from .. import action_exec, action_target
from ..actions import Action
from ..evidence import RunEvidence
from ..frame import Detection, Frame
from ..graph import Graph
from ..local_inference import InferenceJob
from ..ports import Controller
from ..recognizer import VoteFilter
from ..touch_scheduler import TouchHandle, TouchOwner
from ..trace import TraceBuffer, TraceEvent
from ..variables import VariableStore, VarValue
from . import (
    engine_execute,
    engine_lifecycle,
    engine_observe,
    engine_search,
    flow_parallel,
    flow_steps,
    flow_timing,
    flow_touch,
)
from .flow_blocks import LoopFrame as _LoopFrame
from .flow_blocks import as_int as _as_int
from .flow_blocks import branch_marks as _branch_marks
from .flow_blocks import loop_marks as _loop_marks

#: 单次 tick 最多推进步数
MAX_STEPS_PER_TICK = 200
#: 即便没有设备动作，条件/赋值/错误循环也必须及时让出采集线程。
MAX_ADVANCE_SECONDS = 0.01


@dataclass
class _Blocking:
    """当前把游标挡住的那一步（等待识别 / 延时）的计时状态。"""

    step_id: str
    started_at: float
    entered_frame: int
    stable: int = 0
    random_wait_ms: int | None = None


@dataclass
class FlowEngine:
    """把 `graph.flow.steps` 一步步执行掉。"""

    graph: Graph
    controller: Controller
    trace: TraceBuffer = field(default_factory=TraceBuffer)
    on_event: Callable[[TraceEvent], None] | None = None
    on_call: Callable[[str], None] | None = None
    # 只保护设备动作事务；识别/证据/事件不持输入锁，手动触控不会被慢识别阻塞。
    input_guard: Callable[[], contextlib.AbstractContextManager[None]] | None = None

    def __post_init__(self) -> None:
        self.steps: list[dict[str, Any]] = list((self.graph.flow or {}).get("steps") or [])
        self._cond_branches, self._else_to_end = _branch_marks(self.steps)
        self._else_owner = {
            else_index: cond_index
            for cond_index, (else_index, _end) in self._cond_branches.items()
            if else_index is not None
        }
        self._end_owner = {
            end_index: cond_index for cond_index, (_else, end_index) in self._cond_branches.items() if end_index >= 0
        }
        self._loop_marks = _loop_marks(self.steps)
        self._loop_stack: list[_LoopFrame] = []
        self._parallel_children: list[FlowEngine] = []
        self._parallel_end = -1
        self._parent: FlowEngine | None = None
        self._root: FlowEngine = self
        self._branch_path: list[int] = []
        self._range_start = 0
        self._range_end: int | None = None
        self._touch_owner = TouchOwner(f"flow:{uuid.uuid4().hex}")
        self._default_finger = 1
        self._touch_handle: TouchHandle | None = None
        self._assigned_finger: int | None = None
        self._cancelled_contact = False
        self._owner_cancelled = False
        self._touch_step: str | None = None
        self._action_finger = 1
        self._perception_cache: dict[tuple[int, tuple[tuple[str, str], ...]], dict[str, Detection]] = {}
        self.cursor = 0
        self._start_cursor = 0
        self.blocking: _Blocking | None = None
        self.current: str | None = self.steps[0]["id"] if self.steps else None
        # 和状态机保持同一个形状：会话/状态面板读的都是这几个字段
        self.pending: None = None
        self.detections: dict[str, Detection] = {}
        self.variables = VariableStore()
        self.breakpoints: set[str] = set()
        self.paused_at: str | None = None
        # 单步：`_entries` 记"进入步骤"的次数；恢复/单步时把基准设成"下一步"，
        # 下一次进入新步骤（含循环再入同一节）就停 —— 用计数器而不是比较 step_id，
        # 否则"循环体只有一个步骤"时永远停不下来。
        self._entries = 0
        self._skip_entry = -1
        self._pause_next = False
        # 出错重试的冷却时间点（`retry_interval_ms`）：到点之前不推进游标
        self._retry_ready_at = 0.0
        self._stop_requested = threading.Event()
        self._inference_job: tuple[str, InferenceJob] | None = None
        self.result = "idle"  # idle | running | success | failure | cancelled
        # 调用子工作流时当前链挂起：不是用户暂停，也不发 flow_finished。
        # `_runner_busy` 仍算占用（不能编辑/重复启动），但不参与 tick。
        self.waiting = False
        self.waiting_for: str | None = None
        self.stats = {"ticks": 0, "actions": 0, "steps": 0, "failed": 0}
        self.seq = 0
        self._outbox: list[TraceEvent] = []
        self._breakpoint_passed: set[str] = set()
        # 已经报过"开始"的那一步：等待/延时会跨很多帧，不能每帧都重报一次 step_started
        self._announced: str | None = None
        # 从「未接入」模块开跑：只跑这段游离片段，不要补上包围它的循环
        self._detached_start = False
        self._error_retries: dict[str, int] = {}
        self._vote = VoteFilter(_as_int(self.graph.default("vote", 2), 2))
        # 这一拍每个标签实际用的搜索范围：步骤切换范围时用它判断要不要按需重识别
        self._detection_scope: dict[str, str] = {}
        self._break_after: dict[int, str] = {}
        # 执行证据（可选）：每步截图 + 事件流水落盘。由 Session 在开跑时挂上，跑完收回。
        self.evidence: RunEvidence | None = None
        # 当前这一步开始执行的时间（monotonic）：`step_finished` 的 durationMs 用它算
        self._step_started_at: float | None = None
        # 最近一帧：失败时要截"失败瞬间"的画面（`_handle_failure` 拿不到 frame）
        self._last_frame: Frame | None = None
        # 整条链开始的时间：`flow_finished` 报总耗时
        self._run_started_at: float | None = None
        # 这一步实际选中了哪些命中（多目标策略）：`action_executed` 的 extra 用它
        self._last_selection: dict[str, Any] = {}
        self.reset_variables()

    def perceive(self, frame: Frame, search_overrides: dict[str, str] | None = None) -> dict[str, Detection]:
        return engine_search.perceive(self, frame, search_overrides)

    def _step_search_scope(self, params: dict[str, Any]) -> str | None:
        return engine_search._step_search_scope(self, params)

    def _step_search_labels(self, params: dict[str, Any]) -> set[str]:
        return engine_search._step_search_labels(self, params)

    def _step_search_overrides(self) -> dict[str, str]:
        return engine_search._step_search_overrides(self)

    def _apply_step_search(self, frame: Frame, params: dict[str, Any]) -> None:
        engine_search._apply_step_search(self, frame, params)

    def _ensure_scope(self, frame: Frame, label: str, search: str) -> None:
        engine_search._ensure_scope(self, frame, label, search)

    def _hit(self, label: str) -> bool:
        return engine_search._hit(self, label)

    def _best_score_text(self, label: str) -> str:
        return engine_search._best_score_text(self, label)

    def _scores(self) -> dict[str, float]:
        return engine_search._scores(self)

    def locate(self) -> str | None:
        return engine_search.locate(self)

    def reset_variables(self) -> None:
        self.variables.reset(self.graph.variables)

    @property
    def uses_scheduled_touches(self) -> bool:
        return any(
            step.get("type") in ("parallel", "touch") or "finger" in step.get("params", {}) for step in self.steps
        )

    @property
    def touch_owner(self) -> str:
        return self._touch_owner

    @property
    def active_step_ids(self) -> list[str]:
        if self.result != "running":
            return []
        children = tuple(self._parallel_children)
        if children:
            return [step for child in children for step in child.active_step_ids]
        current = self.paused_at or self.current
        return [current] if current else []

    def cancel_actions(self, reason: str = "external") -> None:
        engine_lifecycle.cancel_actions(self, reason)

    def pause_execution(self) -> None:
        engine_lifecycle.pause_execution(self)

    @property
    def paused(self) -> bool:
        return self.paused_at is not None

    def resume(self) -> None:
        engine_lifecycle.resume(self)

    def step(self) -> None:
        engine_lifecycle.step(self)

    def start(self, from_step_id: str | None = None) -> None:
        engine_lifecycle.start(self, from_step_id)

    def wait_for_subflow(self, child_root: str = "") -> None:
        engine_lifecycle.wait_for_subflow(self, child_root)

    def resume_from_subflow(self) -> None:
        engine_lifecycle.resume_from_subflow(self)

    def fail_from_subflow(self, message: str) -> None:
        engine_lifecycle.fail_from_subflow(self, message)

    def request_stop(self) -> None:
        engine_lifecycle.request_stop(self)

    def stop_execution(self) -> None:
        engine_lifecycle.stop_execution(self)

    def tick(self, frame: Frame) -> list[TraceEvent]:
        self._outbox = []
        self._last_frame = frame
        # A queued frame must not enter expensive inference after cancellation.
        # Stop is a control operation, not work to be serviced after YOLO/OCR.
        if self._stop_requested.is_set():
            self.stop_execution()
            return self._flush()
        detections = self.perceive(frame, self._step_search_overrides())
        self.stats["ticks"] += 1
        self.trace.add_frame(frame.index, self.current, [item.to_dict() for item in detections.values()])
        if self.result == "running" and not self.paused and not self.waiting:
            self._advance(frame)
        return self._flush()

    def _advance(self, frame: Frame) -> None:
        engine_execute._advance(self, frame)

    def _cursor_after_disabled_block(self, kind: str, index: int) -> int:
        return engine_execute._cursor_after_disabled_block(self, kind, index)

    def _hydrate_loop_stack(self, start: int) -> None:
        engine_execute._hydrate_loop_stack(self, start)

    def _has_explicit_edges(self) -> bool:
        return engine_execute._has_explicit_edges(self)

    def _repeat_loop_and_jump(self, params: dict[str, Any]) -> bool:
        return engine_execute._repeat_loop_and_jump(self, params)

    def _pop_loop_and_jump_after(self, back_loop_id: str) -> bool:
        return engine_execute._pop_loop_and_jump_after(self, back_loop_id)

    def _try_parallel(self, frame: Frame, params: dict[str, Any]) -> str:
        return flow_parallel.try_parallel(self, frame, params)

    def _all_engines(self) -> list[FlowEngine]:
        return flow_parallel.all_engines(self)

    def _poll_touch(self, step_id: str) -> bool:
        return flow_touch.poll_touch(self, step_id)

    def _finger_for(self, params: dict[str, Any]) -> int:
        return flow_touch.finger_for(self, params)

    def _submit_touch(
        self,
        step_id: str,
        params: dict[str, Any],
        events: list[tuple[float, str, float, float]],
        *,
        owner: TouchOwner | None = None,
    ) -> None:
        flow_touch.submit_touch(self, step_id, params, events, owner=owner)

    def _perform_parallel_action(self, step_id: str, spec: dict[str, Any], params: dict[str, Any]) -> str:
        return flow_touch.perform_parallel_action(self, step_id, spec, params)

    def _perform_touch(self, step_id: str, params: dict[str, Any]) -> None:
        flow_touch.perform_touch(self, step_id, params)

    def _blocking_for(self, step_id: str, frame_index: int) -> _Blocking:
        """取/建这一步的计时状态。**只认进入之后的帧**（见文件头第 1 条）。"""
        if self.blocking is None or self.blocking.step_id != step_id:
            self.blocking = _Blocking(step_id, time.monotonic(), frame_index)
        return self.blocking

    def _try_wait(self, step_id: str, params: dict[str, Any], frame: Frame) -> str:
        return flow_timing.try_wait(self, step_id, params, frame)

    def _try_delay(self, step_id: str, params: dict[str, Any], frame: Frame) -> bool:
        """返回 True = 还在等。"""
        raw_ms = params.get("ms")
        if raw_ms is None or isinstance(raw_ms, bool):
            ms = 500
        else:
            try:
                ms = max(0, int(float(raw_ms)))
            except (TypeError, ValueError):
                ms = 500
        # 只认严格的 True：手改 graph 写成 "true"/1 时按固定延时走，
        # 不能在执行途中抛错把整条流程打断（与前端 `random === true` 一致）。
        random_mode = params.get("random") is True
        if random_mode:
            state = self._blocking_for(step_id, frame.index)
            if state.random_wait_ms is None:

                def bound(value: Any, fallback: int) -> int:
                    if value is None or isinstance(value, bool):
                        return min(600000, max(0, fallback))
                    try:
                        return min(600000, max(0, int(float(value))))
                    except (TypeError, ValueError, OverflowError):
                        return min(600000, max(0, fallback))

                minimum = bound(params.get("minMs"), 0)
                maximum = bound(params.get("maxMs"), minimum if "minMs" in params else ms)
                minimum, maximum = sorted((minimum, maximum))
                state.random_wait_ms = random.randint(minimum, maximum)
                self._emit(
                    "random_delay",
                    message=f"随机等待 {state.random_wait_ms}ms",
                    extra={**self._step_extra(), "randomWaitMs": state.random_wait_ms},
                )
                if self.evidence is not None:
                    self.evidence.merge(
                        self.cursor + 1,
                        {"randomWaitMs": state.random_wait_ms, "message": f"随机等待 {state.random_wait_ms}ms"},
                    )
            ms = state.random_wait_ms
        return self._try_step_phase_delay(step_id, ms, frame)

    def _general_settings(self, params: dict[str, Any]) -> dict[str, Any]:
        return flow_timing.general_settings(params)

    def _with_jitter_ms(self, base_ms: int) -> int:
        if base_ms <= 0:
            return 0
        jitter = _as_int(self.graph.default("delay_jitter_ms", 0), 0)
        if jitter <= 0:
            return base_ms
        return max(0, base_ms + random.randint(-jitter, jitter))

    def _resolve_match_timeout_ms(self, params: dict[str, Any], *, default_fallback: int = 20000) -> int:
        return flow_timing.resolve_match_timeout_ms(self, params, default_fallback=default_fallback)

    def _resolve_pre_delay_ms(self, params: dict[str, Any]) -> int:
        return flow_timing.resolve_pre_delay_ms(self, params)

    def _resolve_post_and_interval_ms(self, params: dict[str, Any]) -> int:
        return flow_timing.resolve_post_and_interval_ms(self, params)

    def _try_step_phase_delay(self, phase_id: str, ms: int, frame: Frame) -> bool:
        """阶段延时（动作前 / 动作后+步骤间隔 / 延时模块）：返回 True 表示还在等待。"""
        if ms <= 0:
            if self.blocking is not None and self.blocking.step_id == phase_id:
                self.blocking = None
            return False
        state = self._blocking_for(phase_id, frame.index)
        if (time.monotonic() - state.started_at) * 1000 >= ms:
            self.blocking = None
            return False
        return True

    def _try_wait_action_target(self, step_id: str, kind: str, params: dict[str, Any], frame: Frame) -> str:
        return flow_timing.try_wait_action_target(self, step_id, kind, params, frame)

    def _fail_action_match_timeout(self, step_id: str, params: dict[str, Any]) -> str:
        return flow_timing.fail_action_match_timeout(self, step_id, params)

    def _condition_ok(self, params: dict[str, Any]) -> bool:
        return engine_execute._condition_ok(self, params)

    def _condition_summary(self, params: dict[str, Any]) -> str:
        return engine_execute._condition_summary(self, params)

    def _call_subflow(self, params: dict[str, Any]) -> None:
        engine_execute._call_subflow(self, params)

    def _spec_for(self, kind: str, params: dict[str, Any]) -> dict[str, Any]:
        return flow_steps.spec_for(self, kind, params)

    def _on_error_settings(self, params: dict[str, Any]) -> dict[str, Any]:
        return flow_steps.on_error_settings(params)

    def _step_index(self, step_id: str) -> int:
        return flow_steps.step_index(self, step_id)

    def _note_retry_wait(self) -> None:
        flow_steps.note_retry_wait(self)

    def _resolve_step_failure(self, step_id: str, params: dict[str, Any], message: str) -> str:
        return flow_steps.resolve_step_failure(self, step_id, params, message)

    def _handle_failure(self, step_id: str, params: dict[str, Any], message: str) -> str:
        return flow_steps.handle_failure(self, step_id, params, message)

    def _perform_step(self, step_id: str, kind: str, params: dict[str, Any]) -> tuple[bool, str]:
        return flow_steps.perform_step(self, step_id, kind, params)

    def _resolved_params(self, spec: dict[str, Any]) -> dict[str, Any]:
        return flow_steps.resolved_params(self, spec)

    def _match_details(self, params: dict[str, Any]) -> dict[str, Any]:
        return flow_steps.match_details(self, params)

    def _perform_setvar(self, params: dict[str, Any]) -> tuple[bool, str]:
        return flow_steps.perform_setvar(self, params)

    def _resolve_setvar_value(self, raw: object) -> VarValue:
        return flow_steps.resolve_setvar_value(self, raw)

    def perform(self, spec: dict[str, Any]) -> str:
        return flow_steps.perform(self, spec)

    def _perform_guarded(self, spec: dict[str, Any]) -> str:
        return flow_steps.perform_guarded(self, spec)

    def run_action(self, action: dict[str, Any]) -> str:
        return flow_steps.run_action(self, action)

    def _resolve_points(
        self,
        action: Action,
        target: str | None,
        x: float | None,
        y: float | None,
    ) -> list[tuple[float, float]]:
        """把目标解析成要点的点列表（多目标策略可能返回多个）。"""
        resolution = action_target.resolve_points(self.detections, self.graph.recognizers, action, target, x, y)
        if resolution.selection is not None:
            self._last_selection = resolution.selection
        return resolution.points

    def _anchor_of(self, label: str) -> tuple[float, float] | None:
        """「离录制位置最近」的锚点：识别器录制时框选区域的中心。"""
        return action_target.anchor_of(self.graph.recognizers, label)

    def _resolve_point(
        self,
        action: Action,
        target: str | None,
        x: float | None,
        y: float | None,
        *,
        allow_auto: bool = False,
    ) -> tuple[float, float]:
        resolution = action_target.resolve_point(
            self.detections,
            self.graph.recognizers,
            action,
            target,
            x,
            y,
            allow_auto=allow_auto,
            randomize=action.random_in_rect,
        )
        if resolution.selection is not None:
            self._last_selection = resolution.selection
        return resolution.points[0]

    def _press(self, name: str) -> None:
        action_exec.press(self.controller, name)

    def _finish(self, result: str, message: str) -> None:
        engine_observe._finish(self, result, message)

    def state(self) -> dict[str, Any]:
        return engine_observe.state(self)

    def _flush(self) -> list[TraceEvent]:
        return engine_observe._flush(self)

    def _loop_progress(self) -> list[dict[str, Any]]:
        return engine_observe._loop_progress(self)

    def _kind_at_cursor(self) -> str:
        return engine_observe._kind_at_cursor(self)

    def _step_extra(self, params: dict[str, Any] | None = None) -> dict[str, Any]:
        return engine_observe._step_extra(self, params)

    def _emit_step_finished(self, message: str) -> TraceEvent:
        return engine_observe._emit_step_finished(self, message)

    def _capture_step(
        self,
        index: int,
        step_id: str,
        kind: str,
        params: dict[str, Any] | None = None,
        *,
        tag: str = "step",
        message: str = "",
    ) -> None:
        engine_observe._capture_step(self, index, step_id, kind, params, tag=tag, message=message)

    def attach_evidence(self, evidence: RunEvidence | None) -> None:
        engine_observe.attach_evidence(self, evidence)

    def close_evidence(self) -> RunEvidence | None:
        return engine_observe.close_evidence(self)

    def _emit(self, type_: str, *, message: str = "", extra: dict[str, Any] | None = None) -> TraceEvent:
        return engine_observe._emit(self, type_, message=message, extra=extra)
