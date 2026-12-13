"""策略树运行闭环：会话生命周期、帧循环接线、worker 动作、投影与 RPC 契约。

覆盖 task-5 的验收点：生命周期/停止并发/异常/感知过期/动作坐标/运行互斥/
claim 发输入前预检/事件与 status 契约。
"""

from __future__ import annotations

import io
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from gamepilot.core.frame import Detection, Frame
from gamepilot.core.geometry import Rect
from gamepilot.core.policy.policy_engine import Status
from gamepilot.core.policy.policy_execution import PolicySkillExecutor, project_detections
from gamepilot.devices.synthetic_test import SyntheticController
from gamepilot.policy import store as policy_store
from gamepilot.project import Project
from gamepilot.rpc.stdio import RpcServer
from gamepilot.session import DeviceSession

# --------------------------------------------------------------------------- #
# 夹具
# --------------------------------------------------------------------------- #


@pytest.fixture()
def session(tmp_path: Path) -> Iterator[DeviceSession]:
    controller = SyntheticController()
    controller.connect()
    created = DeviceSession(
        "synthetic:policy",
        controller,
        Project(root=str(tmp_path / "wf")).ensure(),
        lambda method, params: None,
    )
    # 单测直接连续 tick：关闭 tick_ms 节流（真实运行按工作流 defaults.tick_ms 定期触发）
    created.policy._tick_interval_override = 0.0
    try:
        yield created
    finally:
        created.stop()


def _frame(index: int) -> Frame:
    return Frame(np.zeros((8, 16, 3), dtype=np.uint8), size=(16, 8), index=index, ts=time.time())


def _save_policy(root: str, root_node: dict[str, Any]) -> None:
    policy_store.save_policy(root, {"version": 1, "root": root_node})


def _skill(node_id: str, action: dict[str, Any]) -> dict[str, Any]:
    return {"id": node_id, "type": "skill", "params": {"action": action}}


def _prepare_flow(session: DeviceSession) -> None:
    """给会话一份能持续运行的步骤链（用于"运行互斥"的对照）。"""
    graph = session.graph
    graph.flow = {
        "steps": [
            {"id": "start", "type": "manual", "params": {}},
            {"id": "wait", "type": "delay", "params": {"ms": 10_000}},
        ]
    }
    graph.defaults["evidence"] = False
    graph.save()
    session.reload_graph()


def _delay_policy(duration_ms: int = 30) -> dict[str, Any]:
    return _skill("wait", {"type": "delay", "duration_ms": duration_ms})


def _delay_then_key() -> dict[str, Any]:
    return {
        "id": "root",
        "type": "sequence",
        "children": [
            _skill("wait", {"type": "delay", "duration_ms": 20}),
            _skill("press", {"type": "key", "name": "back"}),
        ],
    }


class _Events:
    def __init__(self, session: DeviceSession) -> None:
        self.items: list[dict[str, Any]] = []
        session.emit = self._emit

    def _emit(self, method: str, params: dict[str, Any]) -> None:
        if method == "engine.event":
            self.items.append(params)

    def types(self) -> list[str]:
        return [str(item.get("type")) for item in self.items]

    def of(self, kind: str) -> list[dict[str, Any]]:
        return [item for item in self.items if item.get("type") == kind]


def _tick_until(
    session: DeviceSession,
    condition: Any,
    *,
    timeout: float = 3.0,
    start_index: int = 0,
    pause: float = 0.02,
) -> int:
    """反复 tick 新帧直到条件成立；返回最后一个帧号。"""
    deadline = time.time() + timeout
    index = start_index
    while time.time() < deadline:
        if condition():
            return index
        index += 1
        session.policy.tick(_frame(index))
        time.sleep(pause)
    assert condition(), "等待条件超时"
    return index


# --------------------------------------------------------------------------- #
# 生命周期 / status / 事件
# --------------------------------------------------------------------------- #


def test_start_requires_saved_policy(session: DeviceSession) -> None:
    with pytest.raises(RuntimeError, match="还没有策略"):
        session.policy.start()
    assert session.policy.status()["running"] is False
    assert session.policy.status()["status"] == "idle"


def test_start_status_stop_and_continues_until_stop(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_then_key())
    events = _Events(session)
    status = session.policy.start()
    assert status["running"] is True
    assert status["workflowRoot"] == session._root_key(session.project.root)
    assert status["runId"]
    assert status["status"] == "running"

    # 根节点成功后下一拍自动复位继续：按键会被按两次以上。
    _tick_until(session, lambda: len(session.controller.keys) >= 2)
    payload = session.policy.status()
    assert payload["running"] is True
    assert payload["nodes"]
    assert set(payload["nodes"]) == {"root", "wait", "press"}
    assert "policy_started" in events.types()
    node_events = events.of("policy_node_status")
    assert node_events and all(item["extra"]["runId"] == status["runId"] for item in node_events)
    assert {item["node"] for item in node_events} >= {"root", "wait", "press"}
    assert all(item["extra"]["status"] in ("idle", "running", "success", "failure") for item in node_events)

    stopped = session.policy.stop()
    assert stopped["running"] is False
    assert stopped["status"] == "stopped"
    assert stopped["nodes"] == {}
    assert session.running is False
    stop_events = events.of("policy_stopped")
    assert stop_events and stop_events[-1]["extra"]["runId"] == status["runId"]
    assert stop_events[-1]["workflowRoot"] == status["workflowRoot"]
    assert stop_events[-1]["deviceId"] == session.device_id


def test_status_reports_real_running_root(session: DeviceSession, tmp_path: Path) -> None:
    other = tmp_path / "other"
    other.mkdir()
    _save_policy(session.project.root, _delay_policy(500))
    session.policy.start()
    try:
        payload = session.policy.status(str(other))
        assert payload["running"] is True
        assert payload["workflowRoot"] == session._root_key(session.project.root)
    finally:
        session.policy.stop()


def test_delay_does_not_block_tick(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(500))
    session.policy.start()
    try:
        started = time.perf_counter()
        session.policy.tick(_frame(1))
        elapsed = time.perf_counter() - started
        assert elapsed < 0.1, f"tick 被动作阻塞了 {elapsed:.3f}s"
        assert session.policy.status()["nodes"]["wait"]["status"] == "running"
    finally:
        session.policy.stop()


def test_stop_cancels_running_delay_and_joins_worker(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    executor = session.policy._executor
    assert executor is not None

    started = time.perf_counter()
    status = session.policy.stop()
    elapsed = time.perf_counter() - started
    assert status["running"] is False
    assert elapsed < 2.0, f"停止等了 {elapsed:.2f}s（动作取消没生效）"
    assert executor._worker is not None and not executor._worker.is_alive()


def test_concurrent_stop_from_other_thread_is_safe(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    errors: list[BaseException] = []

    def stop() -> None:
        try:
            session.policy.stop()
        except BaseException as error:  # pragma: no cover - 失败时用于断言
            errors.append(error)

    thread = threading.Thread(target=stop)
    started = time.perf_counter()
    thread.start()
    thread.join(3)
    assert not thread.is_alive()
    assert not errors
    assert time.perf_counter() - started < 2.0
    assert session.policy.status()["running"] is False


def test_timeout_preempts_running_swipe(session: DeviceSession) -> None:
    _save_policy(
        session.project.root,
        {
            "id": "root",
            "type": "timeout",
            "params": {"seconds": 0.1},
            "children": [
                _skill(
                    "swipe",
                    {"type": "swipe", "x": 0.2, "y": 0.5, "to": [0.2, 0.9], "duration_ms": 1000},
                )
            ],
        },
    )
    session.policy.start()
    try:
        index = 0
        deadline = time.time() + 3
        while time.time() < deadline:
            index += 1
            session.policy.tick(_frame(index))
            nodes = session.policy.status()["nodes"]
            if nodes.get("root", {}).get("status") == "failure":
                break
            time.sleep(0.02)
        assert session.policy.status()["nodes"]["root"]["status"] == "failure"
        # 被取消的滑动必须把 UP 收干净（action_exec 的 finally）
        assert any(item[0] == "up" for item in session.controller.touches)
    finally:
        session.policy.stop()


def test_runtime_exception_marks_error_and_tears_down(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(500))
    events = _Events(session)
    session.policy.start()
    runner = session.policy._runner
    assert runner is not None

    def boom() -> Any:
        raise RuntimeError("决策炸了")

    runner.tick = boom  # type: ignore[method-assign]
    session.policy.tick(_frame(2))
    payload = session.policy.status()
    assert payload["running"] is False
    assert payload["status"] == "error"
    assert "决策炸了" in (payload["error"] or "")
    stopped = events.of("policy_stopped")
    assert stopped and "决策炸了" in str(stopped[-1]["extra"].get("error"))
    assert session.running is False


# --------------------------------------------------------------------------- #
# 互斥
# --------------------------------------------------------------------------- #


def test_policy_and_workflow_runs_are_mutually_exclusive(session: DeviceSession, tmp_path: Path) -> None:
    _save_policy(session.project.root, _delay_policy(500))
    _prepare_flow(session)
    # 有步骤链 run 在跑 → 策略不能起
    session.start_run()
    with pytest.raises(RuntimeError, match="已有工作流在运行"):
        session.policy.start()
    session.stop_run()
    # 策略在跑 → 步骤链 run 不能起（两个方向都堵住）
    session.policy.start()
    try:
        with pytest.raises(RuntimeError, match="策略正在运行"):
            session.start_run()
        with pytest.raises(RuntimeError, match="策略运行中"):
            session.run_action({"type": "key", "value": "back"})
    finally:
        session.policy.stop()


# --------------------------------------------------------------------------- #
# 感知投影 / 动作坐标
# --------------------------------------------------------------------------- #


def test_projection_only_confirmed_and_clears_stale() -> None:
    blackboard: dict[str, Any] = {}
    detections = {
        "ok": Detection("ok", Rect(0.2, 0.3, 0.1, 0.1), score=0.93, state="confirmed"),
        "pending": Detection("pending", Rect(0.5, 0.5, 0.1, 0.1), score=0.7, state="pending"),
    }
    projected = project_detections(blackboard, detections, set())
    assert projected == {"ok"}
    assert blackboard["detections.ok"] is True
    assert blackboard["scores.ok"] == 0.93
    assert blackboard["coords.ok"] == [0.25, 0.35]
    assert "detections.pending" not in blackboard

    # 下一拍 ok 不再命中：旧键必须清掉（不残留上一次命中）
    projected = project_detections(blackboard, {}, projected)
    assert projected == set()
    assert "detections.ok" not in blackboard
    assert "scores.ok" not in blackboard
    assert "coords.ok" not in blackboard


class _FakeRecognizer:
    """最简识别器：`detect(frame)` 返回一个确认用的 Detection（投票过滤在 perceive 里）。"""

    enabled = True

    def __init__(self) -> None:
        self.hit = True

    def detect(self, frame: Frame) -> list[Detection]:
        return [Detection("btn", Rect(0.30, 0.30, 0.20, 0.10), score=0.9)] if self.hit else []


def test_runtime_projects_confirmed_hits_and_clears_when_gone(session: DeviceSession) -> None:
    recognizer = _FakeRecognizer()
    session.graph.recognizers["btn"] = recognizer  # type: ignore[index]
    _save_policy(session.project.root, _delay_policy(500))
    session.policy.start()
    try:
        session.policy.tick(_frame(1))  # 第 1 拍：投票未确认
        first = session.policy.status()["blackboard"]
        assert "detections.btn" not in first
        session.policy.tick(_frame(2))  # 第 2 拍：confirmed
        confirmed = session.policy.status()["blackboard"]
        assert confirmed["detections.btn"] is True
        assert confirmed["coords.btn"] == [0.4, 0.35]
        recognizer.hit = False
        session.policy.tick(_frame(3))
        stale = session.policy.status()["blackboard"]
        assert "detections.btn" not in stale
        assert "scores.btn" not in stale
        assert "coords.btn" not in stale
    finally:
        session.policy.stop()


def test_click_target_uses_projected_coords(session: DeviceSession) -> None:
    session.graph.recognizers["btn"] = _FakeRecognizer()  # type: ignore[index]
    _save_policy(session.project.root, _skill("tap", {"type": "tap", "target": "btn"}))
    session.policy.start()
    try:
        _tick_until(session, lambda: any(item[0] == "up" for item in session.controller.touches))
        down = next(item for item in session.controller.touches if item[0] == "down")
        assert down[1] == pytest.approx(0.4, abs=0.02)
        assert down[2] == pytest.approx(0.35, abs=0.02)
        assert any(item[0] == "up" for item in session.controller.touches)
    finally:
        session.policy.stop()


def test_claim_conflict_blocks_input_before_it_is_sent(session: DeviceSession) -> None:
    executor = PolicySkillExecutor(
        session.controller,
        {},
        claim_guard=lambda node_id: "资源「input.pointer」已被节点「other」占用",
    )

    class _World:
        now = 0.0

        @staticmethod
        def get(key: str) -> Any:
            return None

    action = {"type": "key", "name": "back"}
    try:
        assert executor.run_node(action, _World(), "mine") is Status.FAILURE
        assert session.controller.keys == []
    finally:
        executor.close()


# --------------------------------------------------------------------------- #
# RPC 契约
# --------------------------------------------------------------------------- #


def _server_with(session: DeviceSession) -> RpcServer:
    server = RpcServer(io.StringIO(), io.StringIO())
    server.sessions.sessions[session.device_id] = session
    return server


def test_policy_run_rpc_contract(session: DeviceSession) -> None:
    server = _server_with(session)
    assert "policy.run.start" in server._handlers
    assert "policy.run.stop" in server._handlers
    assert "policy.run.status" in server._handlers

    with pytest.raises(ValueError, match="deviceId"):
        server._handlers["policy.run.start"]({})

    _save_policy(session.project.root, _delay_policy(500))
    started = server._handlers["policy.run.start"]({"deviceId": session.device_id})
    assert started["running"] is True and started["runId"]
    status = server._handlers["policy.run.status"](
        {
            "deviceId": session.device_id,
            "workflowRoot": "/definitely/not/the/running/root",
        }
    )
    assert status["running"] is True
    assert status["workflowRoot"] == started["workflowRoot"]
    assert "nodes" in status and "blackboard" in status
    stopped = server._handlers["policy.run.stop"]({"deviceId": session.device_id})
    assert stopped["running"] is False


# --------------------------------------------------------------------------- #
# 安全回归：worker 单次执行 / 目标超时 / 输入锁 / 手动接管 / 精确停止 / 序号
# --------------------------------------------------------------------------- #


def test_worker_executes_each_action_once(session: DeviceSession) -> None:
    """worker 不能在 job 完成但 tick 还没消费时重复执行同一个动作。"""
    _save_policy(session.project.root, _skill("press", {"type": "key", "name": "back"}))
    session.policy.start()
    try:
        session.policy.tick(_frame(1))
        time.sleep(0.2)
        assert session.controller.keys == ["back"]
    finally:
        session.policy.stop()


def test_target_timeout_is_not_reset_every_tick(session: DeviceSession) -> None:
    _save_policy(
        session.project.root,
        _skill("tap", {"type": "tap", "target": "ghost", "timeout_ms": 80}),
    )
    session.policy.start()
    try:
        session.policy.tick(_frame(1))
        assert session.policy.status()["running"] is True
        time.sleep(0.04)
        session.policy.tick(_frame(2))
        assert session.policy.status()["running"] is True
        time.sleep(0.06)
        session.policy.tick(_frame(3))
        assert session.policy.status()["nodes"].get("tap", {}).get("status") == "failure"
    finally:
        session.policy.stop()


def test_delay_does_not_hold_input_lock(session: DeviceSession) -> None:
    """策略跑长延时期间，手动输入不能被输入锁挡住。"""
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    try:
        session.policy.tick(_frame(1))
        started = time.perf_counter()
        with session._automatic_input():
            pass
        assert time.perf_counter() - started < 0.2
        started = time.perf_counter()
        session.tap(0.5, 0.5)
        assert time.perf_counter() - started < 0.5
    finally:
        session.policy.stop()


def test_manual_takeover_stops_policy(session: DeviceSession) -> None:
    events = _Events(session)
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    session._manual_touch = True
    try:
        session.policy.tick(_frame(2))
    finally:
        session._manual_touch = False
    status = session.policy.status()
    assert status["running"] is False
    assert status["status"] == "stopped"
    assert session.running is False
    assert any("手动输入接管" in str(item.get("message")) for item in events.of("policy_stopped"))


def test_rpc_stop_other_root_or_stale_runid_does_not_cancel(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30_000))
    server = _server_with(session)
    started = server._handlers["policy.run.start"]({"deviceId": session.device_id})
    try:
        other = str(session.project.root) + "/other"
        assert (
            server._handlers["policy.run.stop"]({"deviceId": session.device_id, "workflowRoot": other})["running"]
            is True
        )
        assert (
            server._handlers["policy.run.stop"]({"deviceId": session.device_id, "runId": "stale-run"})["running"]
            is True
        )
        stopped = server._handlers["policy.run.stop"]({"deviceId": session.device_id, "runId": started["runId"]})
        assert stopped["running"] is False
    finally:
        session.policy.stop()


def test_event_seq_continuous_across_runs(session: DeviceSession) -> None:
    events = _Events(session)
    _save_policy(session.project.root, _delay_policy(30))
    session.policy.start()
    session.policy.tick(_frame(1))
    session.policy.stop()
    session.policy.start()
    session.policy.tick(_frame(2))
    session.policy.stop()
    seqs = [int(item["seq"]) for item in events.items]
    assert seqs == sorted(seqs)
    assert len(seqs) == len(set(seqs))
    starts = events.of("policy_started")
    assert len(starts) == 2
    assert starts[1]["seq"] > starts[0]["seq"]


def test_event_identity_is_frozen_in_spec(session: DeviceSession) -> None:
    """锁外 emit 用锁内固化的 runId/root：新 run 不能把旧事件贴到新身份上。"""
    events = _Events(session)
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    try:
        session.policy._emit_event(
            "policy_node_status",
            "node-1",
            "",
            {"status": "running"},
            "old-run",
            "/old/root",
        )
        event = events.items[-1]
        assert event["extra"]["runId"] == "old-run"
        assert event["workflowRoot"] == "/old/root"
        assert event["node"] == "node-1"
    finally:
        session.policy.stop()


def test_status_blackboard_is_deep_copied(session: DeviceSession) -> None:
    session.graph.recognizers["btn"] = _FakeRecognizer()  # type: ignore[index]
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    try:
        session.policy.tick(_frame(1))
        session.policy.tick(_frame(2))
        first = session.policy.status()["blackboard"]
        assert first["coords.btn"] == [0.4, 0.35]
        first["coords.btn"][0] = 0.0
        first["detections.btn"] = False
        again = session.policy.status()["blackboard"]
        assert again["coords.btn"] == [0.4, 0.35]
        assert again["detections.btn"] is True
    finally:
        session.policy.stop()


def test_close_timeout_blocks_restart_and_reports_error(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    executor = session.policy._executor
    assert executor is not None
    executor.close = lambda: False  # type: ignore[method-assign]
    try:
        status = session.policy.stop()
        assert status["status"] == "error"
        assert "停止未确认" in (status["error"] or "")
        with pytest.raises(RuntimeError, match="停止未确认"):
            session.policy.start()
        assert session.policy.status()["error"] == status["error"]
        # 闸门未确认 = 仍占用设备：flow/agent 与手动输入都不能绕过
        assert session.policy.active is True
        with pytest.raises(RuntimeError, match="策略正在运行"):
            session.start_run()
        with pytest.raises(RuntimeError, match="手动输入已拒绝"):
            session.tap(0.4, 0.35)
    finally:
        PolicySkillExecutor.close(executor)


def test_status_does_not_wait_for_runtime_lock(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    done = threading.Event()

    def read() -> None:
        session.policy.status()
        done.set()

    thread = threading.Thread(target=read)
    try:
        with session.policy._lock:
            thread.start()
            assert done.wait(0.5), "status 被运行锁挡住了"
    finally:
        thread.join(1)
        session.policy.stop()


def test_claim_only_on_skill_leaf_is_rejected_at_start(session: DeviceSession) -> None:
    _save_policy(
        session.project.root,
        {
            "id": "root",
            "type": "sequence",
            "claim": ["input.pointer"],
            "children": [_skill("press", {"type": "key", "name": "back"})],
        },
    )
    with pytest.raises(RuntimeError, match="claim 只能声明在 skill"):
        session.policy.start()


def test_parallel_same_claim_is_rejected_at_start(session: DeviceSession) -> None:
    _save_policy(
        session.project.root,
        {
            "id": "root",
            "type": "parallel",
            "children": [
                {"id": "a", "type": "skill", "claim": ["res"], "params": {"action": {"type": "key", "name": "back"}}},
                {"id": "b", "type": "skill", "claim": ["res"], "params": {"action": {"type": "key", "name": "back"}}},
            ],
        },
    )
    with pytest.raises(RuntimeError, match="并行分支"):
        session.policy.start()


def test_sequential_same_claim_has_no_false_conflict(session: DeviceSession) -> None:
    """账本按 tick 结算会误报；按节点 status 判断时 A 已完成、B 不应冲突。"""
    _save_policy(
        session.project.root,
        {
            "id": "root",
            "type": "sequence",
            "children": [
                {"id": "a", "type": "skill", "claim": ["res"], "params": {"action": {"type": "key", "name": "back"}}},
                {"id": "b", "type": "skill", "claim": ["res"], "params": {"action": {"type": "key", "name": "back"}}},
            ],
        },
    )
    session.policy.start()
    try:
        _tick_until(session, lambda: len(session.controller.keys) >= 2)
        assert session.controller.keys[:2] == ["back", "back"]
    finally:
        session.policy.stop()


def test_emit_error_does_not_break_execution(session: DeviceSession) -> None:
    _save_policy(session.project.root, _delay_policy(30))

    def boom(method: str, params: dict[str, Any]) -> None:
        raise RuntimeError("emit 炸了")

    session.emit = boom
    session.policy.start()
    try:
        session.policy.tick(_frame(1))
        time.sleep(0.05)
        assert session.policy.status()["running"] is True
    finally:
        session.policy.stop()


def test_policy_and_agent_tasks_are_mutually_exclusive(session: DeviceSession, monkeypatch: pytest.MonkeyPatch) -> None:
    import gamepilot.rpc.agent as agent_rpc

    server = _server_with(session)
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    try:
        with pytest.raises(ValueError, match="策略正在运行"):
            server._handlers["agent.run"](
                {
                    "deviceId": session.device_id,
                    "actions": [{"type": "tap", "x": 0.5, "y": 0.5}],
                }
            )
    finally:
        session.policy.stop()

    class _FakeQueue:
        def list_tasks(self) -> list[dict[str, Any]]:
            return [{"id": "agent_x", "deviceId": session.device_id, "status": "running"}]

        def submit(self, **kwargs: Any) -> dict[str, Any]:
            raise AssertionError("后台任务不应被提交")

    monkeypatch.setattr(agent_rpc, "TASKS", _FakeQueue())
    with pytest.raises(RuntimeError, match="后台动作任务"):
        server._handlers["policy.run.start"]({"deviceId": session.device_id})


def test_agent_run_and_policy_start_are_atomic(session: DeviceSession) -> None:
    """并发 agent.run / policy.run.start：check+submit 与 check+start 必须原子，不能双赢。"""
    from gamepilot.rpc import agent as agent_rpc

    server = _server_with(session)
    _save_policy(session.project.root, _delay_policy(30_000))
    barrier = threading.Barrier(2)
    outcomes: dict[str, Any] = {}

    def run_agent() -> None:
        barrier.wait(2)
        try:
            outcomes["agent"] = server._handlers["agent.run"](
                {
                    "deviceId": session.device_id,
                    "actions": [{"type": "key", "name": "back"}],
                    "repeat": 100,
                    "intervalMs": 20,
                }
            )
        except Exception as error:
            outcomes["agent_error"] = str(error)

    def run_policy() -> None:
        barrier.wait(2)
        try:
            outcomes["policy"] = server._handlers["policy.run.start"]({"deviceId": session.device_id})
        except Exception as error:
            outcomes["policy_error"] = str(error)

    threads = [threading.Thread(target=run_agent), threading.Thread(target=run_policy)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert not (("agent" in outcomes) and ("policy" in outcomes)), "两个 RPC 同时抢到了设备控制权"
    assert ("agent" in outcomes) or ("policy" in outcomes)
    # 清理：恰好一个赢家
    if "agent" in outcomes:
        agent_rpc.TASKS.cancel(str(outcomes["agent"]["taskId"]))
    if "policy" in outcomes:
        session.policy.stop()


# --------------------------------------------------------------------------- #
# 手动输入接管（真实入口，不直接 set _manual_touch）/ 并行叶子各执行一次
# --------------------------------------------------------------------------- #


def test_real_session_tap_takes_over_policy(session: DeviceSession) -> None:
    events = _Events(session)
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    started = time.perf_counter()
    session.tap(0.4, 0.35)  # BUTTON 区域中心，SyntheticController 会计一次 hit
    assert time.perf_counter() - started < 1.0
    assert session.controller.hits == 1
    status = session.policy.status()
    assert status["running"] is False
    assert status["status"] == "stopped"
    assert any("手动输入接管" in str(item.get("message")) for item in events.of("policy_stopped"))


def test_short_manual_press_between_frames_takes_over(session: DeviceSession) -> None:
    """短手势发生在两帧之间也必须立刻停策略（不能等下一拍看 _manual_touch）。"""
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    session.press("back")
    assert session.controller.keys[-1] == "back"
    assert session.policy.status()["running"] is False


def test_realtime_manual_down_takes_over_but_release_does_not(session: DeviceSession) -> None:
    owner = "manual:00000000-0000-0000-0000-000000000000"
    _save_policy(session.project.root, _delay_policy(30_000))
    session.policy.start()
    session.policy.tick(_frame(1))
    with pytest.raises(RuntimeError):
        # SyntheticController 不支持 realtime 通道；接管应发生在能力校验之前
        session.realtime_input(owner, {"type": "scroll", "x": 0.5, "y": 0.5, "hscroll": 0, "vscroll": 1})
    assert session.policy.status()["running"] is False

    session.policy.start()
    session.policy.tick(_frame(2))
    try:
        with pytest.raises(RuntimeError):
            session.realtime_input(owner, {"type": "release"})
        # release 是收尾事件，不能把新起的策略误停
        assert session.policy.status()["running"] is True
    finally:
        session.policy.stop()


def test_parallel_two_leaf_actions_each_execute_once(session: DeviceSession) -> None:
    _save_policy(
        session.project.root,
        {
            "id": "root",
            "type": "parallel",
            "children": [
                {"id": "a", "type": "skill", "params": {"action": {"type": "key", "name": "back"}}},
                {"id": "b", "type": "skill", "params": {"action": {"type": "key", "name": "home"}}},
            ],
        },
    )
    session.policy.start()
    try:
        _tick_until(session, lambda: session.policy.status()["nodes"].get("root", {}).get("status") == "success")
        assert session.controller.keys == ["back", "home"]
        assert session.policy.status()["nodes"]["a"]["status"] == "success"
        assert session.policy.status()["nodes"]["b"]["status"] == "success"
    finally:
        session.policy.stop()


def test_start_rechecks_gate_blocked_before_commit(session: DeviceSession, monkeypatch: pytest.MonkeyPatch) -> None:
    """加载 policy/graph 期间闸门被关上（tick 异常 / close 超时）→ start 必须放弃提交。"""
    from gamepilot.sessions.policy_runtime import GATE_BLOCKED_MESSAGE

    _save_policy(session.project.root, _delay_policy(30_000))
    real_load = session.policy._load_graph_for

    def fake_load(root: str) -> Any:
        session.policy._gate_blocked = GATE_BLOCKED_MESSAGE
        return real_load(root)

    monkeypatch.setattr(session.policy, "_load_graph_for", fake_load)
    with pytest.raises(RuntimeError, match="停止未确认"):
        session.policy.start()
    assert session.policy.status()["running"] is False



def test_root_ticks_periodically_by_tick_ms(session: DeviceSession) -> None:
    """Root 按工作流 defaults.tick_ms 定期触发 Tick；间隔内的采集帧直接丢。"""
    _save_policy(session.project.root, _delay_then_key())
    session.policy._tick_interval_override = None
    session.graph.defaults["tick_ms"] = 60
    session.policy.start()
    try:
        runner = session.policy._runner
        assert runner is not None
        session.policy.tick(_frame(1))
        assert runner.frame == 1
        session.policy.tick(_frame(2))  # 间隔内：不推进
        assert runner.frame == 1
        time.sleep(0.08)
        session.policy.tick(_frame(3))
        assert runner.frame == 2
    finally:
        session.policy.request_stop()



def test_root_ticks_every_n_frames(session: DeviceSession) -> None:
    """defaults.tick_every_frames = N > 1：每 N 个采集帧才推进一拍（省识别/决策算力）。"""
    _save_policy(session.project.root, _delay_then_key())
    session.graph.defaults["tick_every_frames"] = 3
    session.policy._tick_interval_override = 0.0
    session.policy.start()
    try:
        runner = session.policy._runner
        assert runner is not None
        session.policy.tick(_frame(1))
        assert runner.frame == 1
        session.policy.tick(_frame(2))  # 不到 3 帧：丢弃
        session.policy.tick(_frame(3))
        assert runner.frame == 1
        session.policy.tick(_frame(4))  # 距上一拍 3 帧：推进
        assert runner.frame == 2
    finally:
        session.policy.request_stop()
