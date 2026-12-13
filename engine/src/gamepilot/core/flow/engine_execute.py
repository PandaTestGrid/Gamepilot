"""`FlowEngine` 的步骤执行：`_advance` 的游标推进、条件/循环/并行分支与子流程调用。

从 `flow_engine.py` 拆出（FlowEngine 保留同名薄委托，行为与原来逐字一致）。
一拍最多执行一个设备动作，循环/相邻动作先让采集线程推帧；步数上限无法约束同步
点击的耗时（100 次点击可阻塞数秒）。
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

from ..action_exec import ActionDeferredError
from ..frame import Frame
from . import flow_inference
from .flow_blocks import ACTION_KINDS as _ACTION_KINDS
from .flow_blocks import BLOCK_END_KINDS as _BLOCK_END_KINDS
from .flow_blocks import LoopFrame as _LoopFrame
from .flow_blocks import as_int as _as_int
from .flow_blocks import click_target_mode as _click_target_mode
from .flow_model import STEP_KINDS

if TYPE_CHECKING:
    from .flow_engine import FlowEngine

#: 单次 tick 最多推进步数
MAX_STEPS_PER_TICK = 200
#: 即便没有设备动作，条件/赋值/错误循环也必须及时让出采集线程。
MAX_ADVANCE_SECONDS = 0.01


def _advance(engine: FlowEngine, frame: Frame) -> None:
    action_performed = False
    started = time.perf_counter()
    for iteration in range(MAX_STEPS_PER_TICK):
        if engine._stop_requested.is_set():
            engine.stop_execution()
            return
        if iteration and time.perf_counter() - started >= MAX_ADVANCE_SECONDS:
            return
        if engine.result != "running" or engine.paused or engine.waiting:
            return
        if engine._range_end is not None and not engine._range_start <= engine.cursor < engine._range_end:
            engine._finish("success", "并行分支完成")
            return
        if not 0 <= engine.cursor < len(engine.steps):
            engine._finish("success", "整条链跑完了")
            return
        step = engine.steps[engine.cursor]
        step_id = str(step["id"])
        kind = str(step["type"])
        params: dict[str, Any] = dict(step.get("params") or {})
        engine.current = step_id
        # 出错重试的间隔（`retry_interval_ms`）：没到点就原地等，不推进游标、不重复发事件
        if engine._retry_ready_at:
            if time.monotonic() < engine._retry_ready_at:
                return
            engine._retry_ready_at = 0.0
        # 同一拍里从「全屏」步骤走到「区域」步骤（或反过来）时，检测结果要立刻换范围
        engine._apply_step_search(frame, params)

        if params.get("_pendingLink") and engine.cursor != engine._start_cursor and kind not in _BLOCK_END_KINDS:
            engine._finish("success", f"第 {engine.cursor + 1} 步起的模块还没有连线接入，到此结束")
            return

        if step.get("disabled"):
            skip_to = engine._cursor_after_disabled_block(kind, engine.cursor)
            engine._announced = None
            engine._emit("step_skipped", message=f"第 {engine.cursor + 1} 步已停用，跳过")
            engine.cursor = skip_to
            continue

        # 单步：进入一个"新"步骤就停（恢复时那一步自身的再进入不算）
        engine._entries += 1
        if engine._pause_next and engine._entries > engine._skip_entry:
            engine._pause_next = False
            engine.paused_at = step_id
            engine._root.cancel_actions("breakpoint")
            engine._emit("breakpoint_hit", message=f"单步：第 {engine.cursor + 1} 步「{kind}」执行前暂停")
            return

        # 断点：**执行前**停（和状态机的边断点一个语义）
        if step_id in engine.breakpoints and step_id not in engine._breakpoint_passed:
            engine._breakpoint_passed.add(step_id)
            engine.paused_at = step_id
            engine._root.cancel_actions("breakpoint")
            engine._emit("breakpoint_hit", message=f"断点：第 {engine.cursor + 1} 步「{kind}」执行前暂停")
            return

        if engine._announced != step_id:
            # 一次"到达"只报一次：等待/延时会跨帧，重报会把事件流刷满
            engine._announced = step_id
            engine._step_started_at = None  # 上一步没走"完成"路径时别把它的耗时带过来
            engine._emit(
                "step_started",
                message=f"第 {engine.cursor + 1} 步 · {kind}",
                extra=engine._step_extra(params),
            )
            engine._step_started_at = time.monotonic()
            engine._capture_step(engine.cursor + 1, step_id, kind, params)

        if kind == "parallel":
            outcome = engine._try_parallel(frame, params)
            if outcome != "done":
                return
            continue
        if kind == "touch":
            try:
                engine._perform_touch(step_id, params)
            except ActionDeferredError:
                return
            except Exception as error:
                if engine._handle_failure(step_id, params, str(error)) == "fail":
                    return
                continue
        elif kind == "wait":
            outcome = engine._try_wait(step_id, params, frame)
            if outcome in ("wait", "fail"):
                return
            if outcome != "ok":
                # 出错策略已经推进/跳转游标，或要求重新等待：不要再按成功路径推进一次。
                continue
        elif kind == "delay":
            if engine._try_delay(step_id, params, frame):
                return
        elif kind == "end":
            # 「结束」= Python 里的 return：这一支到此为止，**不走块后第一步**。
            # 没有这一步时，条件块后面的步骤是所有支尾的公共后续（分支尾必然落到它），
            # 于是"挑战做完就结束"没法表达（见 flow-branch-layout 的续接边）。
            engine._finish("success", "到达「结束」步骤：本次执行结束")
            return
        elif kind == "cond":
            # 分叉：命中 → 继续做这一块（then 段）；没命中 → 若配了模板匹配等待时间则等待，超时再跳到「否则」或「条件结束」
            # 上一次进入这一支后若被 loopbreak 直接带走，收尾标记会残留：重新进入时先清掉
            engine._break_after.pop(engine.cursor, None)
            if not engine._condition_ok(params):
                cond_wait_ms = engine._resolve_match_timeout_ms(params, default_fallback=0)
                if cond_wait_ms > 0:
                    state = engine._blocking_for(f"{step_id}:cond", frame.index)
                    if (time.monotonic() - state.started_at) * 1000 < cond_wait_ms:
                        return
                    engine.blocking = None
                summary = engine._condition_summary(params)
                else_index, end_index = engine._cond_branches.get(engine.cursor, (None, -1))
                if end_index < 0:
                    # 老写法：只有「条件」、没有配对的「条件结束」—— 没命中就停链（保住老图）
                    engine._finish("failure", f"条件不满足：「{summary}」没命中，链停在这里")
                    return
                engine._emit(
                    "cond_false",
                    message=(
                        f"条件不成立：「{summary}」没命中 → "
                        + ("走「否则」这一支" if else_index is not None else "跳过这一块")
                    ),
                )
                if params.get("_loopRepeat") == "then" and not engine._has_explicit_edges():
                    else_empty = else_index is None or else_index + 1 >= end_index
                    if else_empty:
                        if not engine._repeat_loop_and_jump(params):
                            return
                        engine._announced = None
                        continue
                    if else_index is not None:
                        engine._break_after[engine.cursor] = "else"
                        engine.cursor = else_index + 1
                        engine._announced = None
                        continue
                engine.cursor = end_index + 1 if else_index is None else else_index + 1
                engine._announced = None
                continue
            engine.blocking = None
            if params.get("_loopRepeat") == "else" and not engine._has_explicit_edges():
                else_index, end_index = engine._cond_branches.get(engine.cursor, (None, -1))
                then_end = else_index if else_index is not None else end_index
                if then_end == engine.cursor + 1:
                    if not engine._repeat_loop_and_jump(params):
                        return
                    engine._announced = None
                    continue
                engine._break_after[engine.cursor] = "then"
        elif kind == "else":
            # 走到「否则」= 是从「条件」命中那一支过来的：then 段到此为止，跳过 else 段
            end_index = engine._else_to_end.get(engine.cursor, -1)
            if end_index < 0:
                engine._finish("failure", "「否则」找不到对应的「条件结束」")
                return
            owner = engine._else_owner.get(engine.cursor, -1)
            if owner >= 0 and engine._break_after.pop(owner, ""):
                if not engine._repeat_loop_and_jump(engine.steps[owner].get("params") or {}):
                    return
                engine._announced = None
                continue
            engine._emit("cond_true_done", message="条件成立：这一支做完，跳过「否则」")
            engine.cursor = end_index + 1
            engine._announced = None
            continue
        elif kind == "condend":
            owner = engine._end_owner.get(engine.cursor, -1)
            if owner >= 0 and engine._break_after.pop(owner, ""):
                if not engine._repeat_loop_and_jump(engine.steps[owner].get("params") or {}):
                    return
                engine._announced = None
                continue
        elif kind == "loop":
            count = max(1, _as_int(params.get("count"), 1))
            meta = engine._loop_marks.get(engine.cursor)
            if meta is None:
                engine._finish("failure", "「循环」没有配对的「循环结束」")
                return
            body_start, _loop_end = meta
            engine._loop_stack.append(
                _LoopFrame(
                    loop_index=engine.cursor,
                    body_start=body_start,
                    remaining=count,
                    total=count,
                )
            )
            engine.stats["steps"] += 1
            engine._emit_step_finished(f"第 {engine.cursor + 1} 步完成 · 循环 {count} 次")
            engine._announced = None
            engine.cursor = body_start
            continue
        elif kind == "loopend":
            back = str(params.get("back") or "")
            loop_index = next(
                (i for i, s in enumerate(engine.steps) if str(s.get("id")) == back and s.get("type") == "loop"),
                -1,
            )
            # 禁止用 `frame`：会盖掉 tick 传入的画面帧，下一轮 delay/click 读 frame.index 会崩
            loop_frame = next((item for item in reversed(engine._loop_stack) if item.loop_index == loop_index), None)
            if loop_frame is None or loop_index < 0:
                if engine._detached_start:
                    engine._finish("success", "未接入模块已执行完")
                    return
                engine._finish("failure", "「循环结束」找不到对应的「循环」")
                return
            loop_frame.remaining -= 1
            if loop_frame.remaining > 0:
                engine._emit(
                    "loop_repeat",
                    message=f"循环继续（还剩 {loop_frame.remaining} 次）",
                )
                engine.cursor = loop_frame.body_start
                engine._announced = None
                continue
            while engine._loop_stack and engine._loop_stack[-1].loop_index != loop_index:
                engine._loop_stack.pop()
            if engine._loop_stack:
                engine._loop_stack.pop()
            engine.stats["steps"] += 1
            engine._emit_step_finished(f"第 {engine.cursor + 1} 步完成")
            engine._announced = None
            engine.cursor += 1
            continue
        elif kind == "loopbreak":
            if params.get("_implicit") and not engine._loop_stack:
                engine._announced = None
                engine.cursor += 1
                continue
            if not engine._pop_loop_and_jump_after(str(params.get("back") or "")):
                engine._finish("failure", "「跳出循环」不在任何循环里")
                return
            engine.stats["steps"] += 1
            engine._emit_step_finished(f"第 {engine.cursor + 1} 步完成")
            engine._announced = None
            continue
        elif kind in _ACTION_KINDS:
            if action_performed:
                return
            # 一个动作要跨好几拍走完「等命中 → 动作前延迟 → 动作 → 动作后延迟」。
            # 已经进入哪一段，这一拍就只推进那一段：以前只认 `:post`，其余情况都会
            # 重新调 `_try_wait_action_target()`，用 `:match` 把正在走的 `:pre` 顶掉
            # （`_blocking_for` 按 step_id 换槽），执行前延迟永远走不完 —— 表现就是
            # 「设了 100ms 匹配等待却一直卡在这一步，直到目标出现」。
            phase = str(engine.blocking.step_id) if engine.blocking is not None else ""
            if phase == f"{step_id}:post":
                # 已在等动作后延迟：只检查它是否结束（动作已经做过，不能再点一次）
                if engine._try_step_phase_delay(f"{step_id}:post", engine._resolve_post_and_interval_ms(params), frame):
                    return
            else:
                if phase != f"{step_id}:pre" and engine._touch_step != step_id:
                    # 1) 若是识别器定位的动作，未命中时先按模板匹配等待时间（默认 20s）跨帧等待
                    match_wait = engine._try_wait_action_target(step_id, kind, params, frame)
                    if match_wait == "wait":
                        return
                    if match_wait == "timeout":
                        # 等命中超时就是这一步的结论：不能再走动作前延迟去点一个没命中的
                        # 目标（否则「匹配等待 100ms」实际要多等一个执行前延迟，报错也会
                        # 变成「目标当前没有命中，无法定位」，看不出是等超时）。
                        if engine._fail_action_match_timeout(step_id, params) == "fail":
                            return
                        continue

                # 2) 动作前延迟（pre_delay_ms / pre_action_delay_ms）
                if engine._touch_step != step_id and engine._try_step_phase_delay(
                    f"{step_id}:pre", engine._resolve_pre_delay_ms(params), frame
                ):
                    return

                # 3) 动作前延迟期间目标可能已经丢失：执行前再按同一匹配超时等待。
                # 否则「命中 → 3s 执行前延迟 → 目标消失」会绕过 match_timeout，
                # 直接报「目标当前没有命中，无法定位」，看起来像等待设置完全没生效。
                target = str(params.get("rec") or "").strip()
                if (
                    kind in ("click", "hold")
                    and target
                    and _click_target_mode(params) == "recognizer"
                    and target not in engine.detections
                ):
                    match_wait = engine._try_wait_action_target(step_id, kind, params, frame)
                    if match_wait == "wait":
                        return
                    if match_wait == "timeout":
                        if engine._fail_action_match_timeout(step_id, params) == "fail":
                            return
                        continue

                # 4) 执行本步动作
                try:
                    ok, message = engine._perform_step(step_id, kind, params)
                except ActionDeferredError:
                    # 手动手势抢先占用了输入通道；不走出错策略，下帧重新识别/定位。
                    return
                action_performed = True
                if engine._stop_requested.is_set():
                    engine.stop_execution()
                    return
                if not ok:
                    if engine._handle_failure(step_id, params, message) == "fail":
                        return
                    continue
                engine._error_retries.pop(step_id, None)

                # 4) 动作后延迟 + 步骤间默认间隔（post_delay_ms / post_action_delay_ms + step_interval_ms）
                if engine._try_step_phase_delay(f"{step_id}:post", engine._resolve_post_and_interval_ms(params), frame):
                    return
        elif kind == "inference":
            outcome, message = flow_inference.advance(engine, step_id, params)
            if outcome == "wait":
                return
            if outcome == "fail":
                if engine._handle_failure(step_id, params, message) == "fail":
                    return
                continue
            engine._error_retries.pop(step_id, None)
            engine.stats["actions"] += 1
        elif kind == "setvar":
            ok, message = engine._perform_setvar(params)
            if not ok:
                if engine._handle_failure(step_id, params, message) == "fail":
                    return
                continue
            engine._error_retries.pop(step_id, None)
            engine._emit("action_executed", message=message)
            engine.stats["actions"] += 1
        elif kind == "call":
            engine._call_subflow(params)
            return
        elif kind not in STEP_KINDS:
            engine._finish("failure", f"第 {engine.cursor + 1} 步的类型不认识: {kind}")
            return

        engine.stats["steps"] += 1
        engine._emit_step_finished(f"第 {engine.cursor + 1} 步完成")
        engine._announced = None
        engine.cursor += 1


def _cursor_after_disabled_block(engine: FlowEngine, kind: str, index: int) -> int:
    """停用循环/条件头 = 整块不跑，游标落到对应结束标记之后。"""
    if kind == "parallel":
        owner = engine.steps[index]["id"]
        for target in range(index + 1, len(engine.steps)):
            if (
                engine.steps[target].get("type") == "parallelend"
                and engine.steps[target].get("params", {}).get("parallel") == owner
            ):
                return target + 1
    if kind == "loop":
        meta = engine._loop_marks.get(index)
        if meta is not None:
            return meta[1] + 1
    elif kind == "cond":
        _else, end_index = engine._cond_branches.get(index, (None, -1))
        if end_index >= 0:
            return end_index + 1
    return index + 1


def _hydrate_loop_stack(engine: FlowEngine, start: int) -> None:
    """从中间开跑时补上包围当前步的循环帧，否则 loopend / 条件跳出循环会对不上。"""
    if engine._detached_start:
        # 未接入模块不在循环连线上：补栈会让 loopend 把这一步再跑 N 次
        engine._loop_stack = []
        return
    open_loops: list[int] = []
    for index, step in enumerate(engine.steps):
        if index >= start:
            break
        kind = step.get("type")
        if kind == "loop":
            open_loops.append(index)
        elif kind == "loopend" and open_loops:
            open_loops.pop()
    engine._loop_stack = []
    for loop_index in open_loops:
        meta = engine._loop_marks.get(loop_index)
        if meta is None:
            continue
        body_start, _end = meta
        count = max(1, _as_int((engine.steps[loop_index].get("params") or {}).get("count"), 1))
        engine._loop_stack.append(
            _LoopFrame(loop_index=loop_index, body_start=body_start, remaining=count, total=count)
        )


def _has_explicit_edges(engine: FlowEngine) -> bool:
    """Authored edges make branch tails converge naturally, not implicitly break.

    `_loopRepeat` is legacy layout metadata, never a break instruction in
    an edge-authored graph. Explicit loopbreak/end steps remain authoritative.
    """
    return any(isinstance((step.get("params") or {}).get("_out"), list) for step in engine.steps)


def _repeat_loop_and_jump(engine: FlowEngine, params: dict[str, Any]) -> bool:
    """条件的「这一支再循环」/「另一支结束」：目标循环写进 `_loopRepeatLoop`。

    老图没有这个字段，退回最内层循环（原来的行为）。
    """
    target = str(params.get("_loopRepeatLoop") or "")
    if engine._pop_loop_and_jump_after(target):
        return True
    engine._finish("failure", "「条件」的再循环目标不在当前循环里，请重新连接这一支")
    return False


def _pop_loop_and_jump_after(engine: FlowEngine, back_loop_id: str) -> bool:
    """结束指定（或最内层）循环，游标跳到对应「循环结束」之后。"""
    loop_index = -1
    if back_loop_id:
        loop_index = next(
            (
                i
                for i, step in enumerate(engine.steps)
                if str(step.get("id")) == back_loop_id and step.get("type") == "loop"
            ),
            -1,
        )
        if loop_index < 0 or not any(frame.loop_index == loop_index for frame in engine._loop_stack):
            return False
    elif engine._loop_stack:
        loop_index = engine._loop_stack[-1].loop_index
    else:
        return False
    meta = engine._loop_marks.get(loop_index)
    if meta is None:
        return False
    _, loop_end = meta
    while engine._loop_stack and engine._loop_stack[-1].loop_index != loop_index:
        engine._loop_stack.pop()
    if engine._loop_stack:
        engine._loop_stack.pop()
    engine._emit("loop_break", message="跳出循环（提前结束，不再计剩余次数）")
    engine.cursor = loop_end + 1
    return True


def _condition_ok(engine: FlowEngine, params: dict[str, Any]) -> bool:
    groups = params.get("groups")
    if isinstance(groups, list) and groups:
        for group in groups:
            if not isinstance(group, dict):
                continue
            all_of = group.get("all")
            if not isinstance(all_of, list) or not all_of:
                continue
            labels = [str(item).strip() for item in all_of if item is not None and str(item).strip()]
            if labels and all(engine._hit(label) for label in labels):
                return True
        return False
    label = str(params.get("rec") or "")
    return bool(label) and engine._hit(label)


def _condition_summary(engine: FlowEngine, params: dict[str, Any]) -> str:
    groups = params.get("groups")
    if isinstance(groups, list) and groups:
        parts: list[str] = []
        for group in groups:
            if not isinstance(group, dict):
                continue
            all_of = group.get("all")
            if not isinstance(all_of, list):
                continue
            labels = [str(item).strip() for item in all_of if item is not None and str(item).strip()]
            if labels:
                parts.append(" 且 ".join(labels))
        if parts:
            return " 或 ".join(parts)
    return str(params.get("rec") or "")


def _call_subflow(engine: FlowEngine, params: dict[str, Any]) -> None:
    """「调用子流程」：在后台跑另一份工作流，跑完再回到当前链下一条。

    和状态机的「运行子工作流」共用 `on_call` → 会话层 `_call_workflow`，但两边语义不同：
    状态机调用后继续自己的边；FlowEngine 调用后由会话层把当前链挂起（`wait_for_subflow`），
    子链结束再恢复。不能再像旧版一样调用完就 `_finish(success)` 把当前链整份结束。
    """
    name = str(params.get("name") or "").strip()
    if not name:
        engine._finish("failure", "「调用子流程」还没选要调用哪份工作流")
        return
    if engine.on_call is None:
        engine._finish("failure", "当前环境不支持调用子流程")
        return
    try:
        engine.on_call(name)
    except Exception as exc:
        engine._finish("failure", f"调用子流程「{name}」失败：{exc}")
        return
    engine._emit("action_executed", message=f"调用子流程「{name}」")
    if engine.waiting:
        # 会话层已经启动子链并让本链挂起：不要收尾，等子链跑完再回来。
        return
    engine._finish("success", f"已切到子流程「{name}」")
