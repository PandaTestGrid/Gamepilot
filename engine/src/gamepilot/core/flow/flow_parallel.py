"""`FlowEngine` 的并行编排：并行块的分支引擎创建 / 逐帧推进 / join 收尾。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
并行块之间共享 graph/variables/evidence/停止信号，但各自持有游标与分支路径；
这些字段直写在分支创建处（历史行为），拆出后保持不引入新的抽象层。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ..frame import Frame

if TYPE_CHECKING:
    from .flow_engine import FlowEngine


def all_engines(engine: FlowEngine) -> list[FlowEngine]:
    return [engine, *(child for child in engine._parallel_children for child in all_engines(child))]


def try_parallel(engine: FlowEngine, frame: Frame, params: dict[str, Any]) -> str:
    from .flow_engine import FlowEngine

    if not engine._parallel_children:
        owner = engine.steps[engine.cursor]["id"]
        markers = []
        end = -1
        for index in range(engine.cursor + 1, len(engine.steps)):
            step = engine.steps[index]
            if step.get("params", {}).get("parallel") != owner:
                continue
            if step.get("type") == "parallelbranch":
                markers.append(index)
            elif step.get("type") == "parallelend":
                end = index
                break
        if end < 0 or len(markers) != params.get("branches", 2):
            engine._finish("failure", "并行块边界不完整")
            return "failed"
        if sum(1 for _ in all_engines(engine._root)) + len(markers) > 32:
            engine._finish("failure", "并行嵌套超过执行分支上限")
            return "failed"
        engine._parallel_end = end
        for number, (start, limit) in enumerate(zip(markers, [*markers[1:], end], strict=True), 1):
            child = FlowEngine(engine.graph, engine.controller, input_guard=engine.input_guard)
            child.start()
            child._outbox = []
            child._parent = engine
            child.breakpoints = engine._root.breakpoints
            child._root = engine._root
            child._stop_requested = engine._root._stop_requested
            child._branch_path = [*engine._branch_path, number]
            child.steps = engine.steps
            child.variables = engine.variables
            child.evidence = engine.evidence
            child.cursor = start + 1
            child._range_start = start + 1
            child._range_end = limit
            child.current = engine.steps[start + 1]["id"] if start + 1 < limit else None
            child._default_finger = number
            engine._parallel_children.append(child)
            if engine._root._stop_requested.is_set() or engine._root.paused:
                child.cancel_actions("stop")
                return "failed"
    for child in tuple(engine._parallel_children):
        if child.result == "running":
            child._last_frame = frame
            child.perceive(frame, child._step_search_overrides())
            if not child.paused:
                child._advance(frame)
            if child.paused:
                engine._root.paused_at = child.paused_at
                engine._root.cancel_actions("breakpoint")
                return "waiting"
        if params.get("mode", "all") == "all" and child.result in ("failure", "cancelled"):
            engine._finish("failure", "并行分支失败")
            return "failed"
        if params.get("mode", "all") == "any" and child.result == "success":
            break
    outcomes = [child.result for child in engine._parallel_children]
    success = (
        all(result == "success" for result in outcomes) if params.get("mode", "all") == "all" else "success" in outcomes
    )
    if success:
        for child in engine._parallel_children:
            child.cancel_actions("join")
        engine._parallel_children = []
        engine._emit_step_finished("并行块完成")
        engine._announced = None
        engine.cursor = engine._parallel_end + 1
        return "done"
    if all(result != "running" for result in outcomes):
        engine._finish("failure", "所有并行分支失败")
        return "failed"
    return "waiting"
