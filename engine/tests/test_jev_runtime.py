"""`sessions/jev_runtime`：决策请求形状、动作绑定、置信度、停止条件、事件、互斥。

全部用 fake session / graph / client / executor：不连设备、不发真实 HTTP、不等真实时钟。
"""

from __future__ import annotations

import contextlib
import copy
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

from gamepilot.core.frame import Detection, Frame
from gamepilot.core.geometry import Rect
from gamepilot.core.policy.policy_engine import Status
from gamepilot.core.trace import TraceBuffer
from gamepilot.jev.client import JevAnswer, JevResult
from gamepilot.project import Project
from gamepilot.sessions.jev_runtime import GATE_BLOCKED_MESSAGE, JevRuntime

# --------------------------------------------------------------------------- #
# fakes
# --------------------------------------------------------------------------- #


class FakeGraph:
    def __init__(self, labels: tuple[str, ...] = ("enemy", "door")) -> None:
        self.recognizers: dict[str, Any] = {label: object() for label in labels}
        self.defaults: dict[str, Any] = {"vote": 1}

    def default(self, key: str, fallback: object) -> object:
        return self.defaults.get(key, fallback)


class FakeSession:
    def __init__(self, root: str, graph: FakeGraph | None = None) -> None:
        self.device_id = "android:test"
        self.project = Project(root=root)
        self.graph = graph or FakeGraph()
        self.trace = TraceBuffer()
        self.events: list[dict[str, Any]] = []
        self.running = False
        self._manual_touch = False
        self._stop = threading.Event()
        self._lifecycle_lock = threading.RLock()
        self.lock = threading.RLock()
        self.controller = object()
        self.policy = SimpleNamespace(active=False)

    def _root_key(self, root: str | None) -> str:
        return (root or "").strip()

    def _same_root(self, left: str | None, right: str | None) -> bool:
        a = self._root_key(left)
        b = self._root_key(right)
        return bool(a) and a == b

    def _any_running(self) -> bool:
        return bool(self.policy.active)

    def emit(self, method: str, payload: dict[str, Any]) -> None:
        if method == "engine.event":
            self.events.append(payload)

    def _automatic_input(self) -> Any:
        return contextlib.nullcontext()


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class FakeExecutor:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.closed = 0
        self.stop_requests = 0
        self.result = Status.SUCCESS
        self.last_error = ""
        self.close_ok = True

    def run_node(self, action: dict[str, Any], world: Any, node_id: str) -> Status:
        self.calls.append({"action": copy.deepcopy(action), "node_id": node_id, "now": world.now})
        return self.result

    def request_stop(self) -> None:
        self.stop_requests += 1

    def close(self) -> bool:
        self.closed += 1
        return self.close_ok


class FakeClient:
    def __init__(self, batches: list[list[tuple[str, str, float]]] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.batches = [list(batch) for batch in (batches or [])]

    def complete(self, state: dict[str, Any], questions: dict[str, dict[str, Any]]) -> JevResult:
        self.calls.append({"state": copy.deepcopy(state), "questions": copy.deepcopy(questions)})
        batch = self.batches.pop(0) if self.batches else []
        answers = tuple(JevAnswer(question_id, value, confidence) for question_id, value, confidence in batch)
        return JevResult("fake-model", answers, {"inputTokens": 7, "outputTokens": 3})


class _BlockingClient:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def complete(self, state: dict[str, Any], questions: dict[str, dict[str, Any]]) -> JevResult:
        self.started.set()
        assert self.release.wait(2.0)
        return JevResult("fake-model", (JevAnswer("danger", "no", 0.1),), {})


def _frame(index: int) -> Frame:
    return Frame(image=np.zeros((4, 4, 3), dtype=np.uint8), size=(10, 10), index=index)


@pytest.fixture
def detections(monkeypatch: pytest.MonkeyPatch) -> dict[str, dict[str, Detection]]:
    holder = {
        "value": {
            "enemy": Detection("enemy", Rect(0.2, 0.3, 0.1, 0.1), 0.9, state="confirmed"),
            "door": Detection("door", Rect(0.6, 0.4, 0.1, 0.1), 0.8, state="confirmed"),
        }
    }

    def fake_perceive_all(recognizers: Any, frame: Frame, vote: Any) -> list[Detection]:
        return [copy.deepcopy(detection) for detection in holder["value"].values()]

    monkeypatch.setattr("gamepilot.sessions.jev_runtime.perceive_all", fake_perceive_all)
    return holder


def _runtime(
    tmp_path: Path,
    *,
    synchronous: bool = True,
    graph: FakeGraph | None = None,
) -> tuple[JevRuntime, FakeSession, FakeExecutor, FakeClock]:
    session = FakeSession(str(tmp_path), graph=graph)
    executor = FakeExecutor()
    clock = FakeClock()
    runtime = JevRuntime(
        session,
        clock=clock,
        synchronous=synchronous,
        executor_factory=lambda _session: executor,
    )
    return runtime, session, executor, clock


# --------------------------------------------------------------------------- #
# config helpers
# --------------------------------------------------------------------------- #


def _automation(
    actions: list[dict[str, Any]],
    questions: list[dict[str, Any]] | None = None,
    *,
    recognizers: tuple[str, ...] = ("enemy", "door"),
    interval_ms: int = 1,
    confidence: float = 0.55,
    max_steps: int = 10,
    stop: dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "version": 1,
        "goal": "测试",
        "recognizers": list(recognizers),
        "intervalMs": interval_ms,
        "confidence": confidence,
        "maxSteps": max_steps,
        "actions": actions,
        "questions": questions or [],
    }
    if stop is not None:
        payload["stop"] = stop
    return payload


def _tap_point(action_id: str = "hit", *, x: float = 0.5, y: float = 0.5) -> dict[str, Any]:
    return {
        "id": action_id,
        "label": f"点 {action_id}",
        "kind": "tap",
        "target": {"kind": "fixed-point", "x": x, "y": y},
    }


def _tap_label(action_id: str = "hit", label: str = "enemy") -> dict[str, Any]:
    return {
        "id": action_id,
        "label": f"点 {label}",
        "kind": "tap",
        "target": {"kind": "fixed-label", "label": label},
    }


def _tap_answer(question_id: str = "target", action_id: str = "hit") -> dict[str, Any]:
    return {
        "id": action_id,
        "label": "点选中的元素",
        "kind": "tap",
        "target": {"kind": "answer", "questionId": question_id},
    }


def _swipe_answer(question_id: str = "dir", action_id: str = "walk") -> dict[str, Any]:
    return {
        "id": action_id,
        "label": "按答案滑动",
        "kind": "swipe",
        "direction": {"kind": "answer", "questionId": question_id},
    }


def _wait_action(action_id: str = "wait", ms: int = 50) -> dict[str, Any]:
    return {"id": action_id, "label": "等", "kind": "wait", "ms": ms}


def _elements_question(question_id: str = "target") -> dict[str, Any]:
    return {"id": question_id, "type": "choice", "instructions": "选一个画面元素", "options": {"kind": "elements"}}


def _noul(question_id: str = "danger") -> dict[str, Any]:
    return {"id": question_id, "type": "noul", "instructions": "危险吗？"}


def _direction_question(question_id: str = "dir") -> dict[str, Any]:
    return {
        "id": question_id,
        "type": "choice",
        "instructions": "往哪边滑？",
        "options": {
            "kind": "fixed",
            "items": [{"value": value, "label": value} for value in ("up", "down", "left", "right")],
        },
    }


def _events(session: FakeSession, kind: str | None = None) -> list[dict[str, Any]]:
    if kind is None:
        return list(session.events)
    return [event for event in session.events if event["type"] == kind]


def _tick(runtime: JevRuntime, clock: FakeClock, index: int, *, advance: float = 0.01) -> None:
    clock.advance(advance)
    runtime.tick(_frame(index))


# --------------------------------------------------------------------------- #
# 生命周期 / 事件
# --------------------------------------------------------------------------- #


def test_start_publishes_status_and_event_shape(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, _clock = _runtime(tmp_path)
    client = FakeClient()
    status = runtime.start(None, _automation([_wait_action()]), client)
    assert status["running"] is True
    assert status["status"] == "running"
    assert status["workflowRoot"] == str(tmp_path)
    assert status["runId"]
    assert status["step"] == 0
    assert status["error"] is None
    assert session.running is True

    started = _events(session, "jev_started")
    assert len(started) == 1
    payload = started[0]
    assert payload["deviceId"] == "android:test"
    assert payload["workflowRoot"] == str(tmp_path)
    assert payload["extra"]["runId"] == status["runId"]
    assert isinstance(payload["seq"], int)
    assert isinstance(payload["ts"], float)
    assert runtime.active is True
    assert runtime.running is True
    runtime.shutdown()
    assert executor.closed == 1


def test_idle_status_shape(tmp_path: Path) -> None:
    runtime, session, _executor, _clock = _runtime(tmp_path)
    status = runtime.status()
    assert status == {
        "running": False,
        "workflowRoot": str(tmp_path),
        "runId": None,
        "status": "idle",
        "step": 0,
        "error": None,
    }
    session.running = True
    with pytest.raises(RuntimeError, match="已有工作流在运行"):
        runtime.start(None, _automation([_wait_action()]), FakeClient())


def test_start_requires_existing_recognizers(tmp_path: Path) -> None:
    runtime, _session, _executor, _clock = _runtime(tmp_path)
    automation = _automation([_wait_action()], recognizers=("enemy", "missing"))
    with pytest.raises(RuntimeError, match="识别器不存在：missing"):
        runtime.start(None, automation, FakeClient())


def test_mutual_exclusion_with_policy_and_second_start(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, _executor, _clock = _runtime(tmp_path)
    session.policy.active = True
    with pytest.raises(RuntimeError, match="策略正在运行"):
        runtime.start(None, _automation([_wait_action()]), FakeClient())

    session.policy.active = False
    runtime.start(None, _automation([_wait_action()]), FakeClient())
    with pytest.raises(RuntimeError, match="Jev 已在运行"):
        runtime.start(None, _automation([_wait_action()]), FakeClient())
    runtime.shutdown()


def test_manual_touch_stops_run(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, _clock = _runtime(tmp_path)
    runtime.start(None, _automation([_wait_action()]), FakeClient())
    session._manual_touch = True
    runtime.tick(_frame(1))
    stopped = _events(session, "jev_stopped")
    assert len(stopped) == 1
    assert "手动输入接管" in stopped[0]["message"]
    assert runtime.status()["status"] == "stopped"
    assert session.running is False
    assert executor.closed == 1


def test_shutdown_stops_without_raising(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, _clock = _runtime(tmp_path)
    runtime.start(None, _automation([_wait_action()]), FakeClient())
    session._stop.set()
    runtime.shutdown()
    assert runtime.status()["status"] == "stopped"
    assert session.running is False
    assert executor.closed == 1


# --------------------------------------------------------------------------- #
# 决策请求形状
# --------------------------------------------------------------------------- #


def test_request_contains_state_elements_and_expanded_questions(
    tmp_path: Path, detections: dict[str, Any]
) -> None:
    runtime, _session, _executor, clock = _runtime(tmp_path)
    client = FakeClient([[("next_action", "hit", 0.9)]])
    automation = _automation(
        [_tap_point("hit"), _wait_action("wait")],
        [_elements_question("target"), _noul("danger")],
    )
    runtime.start(None, automation, client)
    _tick(runtime, clock, 1)

    assert len(client.calls) == 1
    request = client.calls[0]
    state = request["state"]
    assert state["goal"] == "测试"
    assert state["step"] == 0
    assert state["last_action"] is None
    elements = state["elements"]
    assert [(element["id"], element["label"]) for element in elements] == [("e1", "enemy"), ("e2", "door")]
    assert elements[0]["x"] == 0.25
    assert elements[0]["y"] == 0.35
    assert elements[0]["score"] == 0.9

    questions = request["questions"]
    assert isinstance(questions, dict), "System One 的 questions 必须是字典"
    assert set(questions) == {"next_action", "target", "danger"}
    assert "id" not in questions["next_action"]
    assert questions["next_action"]["type"] == "choice"
    assert [item["value"] for item in questions["next_action"]["options"]] == ["hit", "wait"]
    assert questions["target"]["type"] == "choice"
    assert [item["value"] for item in questions["target"]["options"]] == ["e1", "e2"]
    assert "enemy" in questions["target"]["options"][0]["label"]
    assert questions["danger"] == {"type": "noul", "instructions": "危险吗？"}
    runtime.shutdown()


def test_collects_multiple_instances_of_same_label(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一识别器在一帧里有多个命中（消消乐多个同色格子）时，全部进 state.elements。"""

    def fake_perceive_all(recognizers: Any, frame: Frame, vote: Any) -> list[Detection]:
        return [
            Detection("enemy", Rect(0.1, 0.1, 0.05, 0.05), 0.9, state="confirmed"),
            Detection("enemy", Rect(0.2, 0.1, 0.05, 0.05), 0.8, state="confirmed"),
        ]

    monkeypatch.setattr("gamepilot.sessions.jev_runtime.perceive_all", fake_perceive_all)
    runtime, _session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("target", "e2", 0.9)]])
    runtime.start(None, _automation([_tap_answer("target")], [_elements_question("target")]), client)
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    options = client.calls[0]["questions"]["target"]["options"]
    assert [item["value"] for item in options] == ["e1", "e2"]
    assert executor.calls[0]["action"] == {"type": "tap", "x": 0.225, "y": 0.125}
    runtime.shutdown()


def test_element_question_without_elements_waits_without_empty_request(
    tmp_path: Path, detections: dict[str, Any]
) -> None:
    detections["value"] = {}
    runtime, session, _executor, clock = _runtime(tmp_path)
    client = FakeClient()
    runtime.start(None, _automation([_tap_answer("target")], [_elements_question("target")]), client)
    _tick(runtime, clock, 1)
    assert client.calls == [], "没有元素时不能发空 choice，应该等识别结果"
    actions = _events(session, "jev_action")
    assert actions[0]["extra"]["result"] == "no_elements"
    runtime.shutdown()


def test_single_action_without_other_questions_still_asks_next_action(
    tmp_path: Path, detections: dict[str, Any]
) -> None:
    runtime, _session, _executor, clock = _runtime(tmp_path)
    client = FakeClient()
    runtime.start(None, _automation([_tap_point()]), client)
    _tick(runtime, clock, 1)
    question_ids = list(client.calls[0]["questions"])
    assert "next_action" in question_ids, "questions 不能为空，单个动作也要补一个选择题"
    runtime.shutdown()


def test_single_action_with_other_questions_skips_next_action(
    tmp_path: Path, detections: dict[str, Any]
) -> None:
    runtime, _session, _executor, clock = _runtime(tmp_path)
    client = FakeClient()
    runtime.start(None, _automation([_tap_point()], [_noul()]), client)
    _tick(runtime, clock, 1)
    question_ids = list(client.calls[0]["questions"])
    assert "next_action" not in question_ids
    runtime.shutdown()


# --------------------------------------------------------------------------- #
# 动作绑定 / 执行
# --------------------------------------------------------------------------- #


def test_tap_fixed_point_executes(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    runtime.start(None, _automation([_tap_point("hit", x=0.4, y=0.6)]), FakeClient())
    _tick(runtime, clock, 1)  # 发起决策
    _tick(runtime, clock, 2)  # 处理答案，提交动作
    _tick(runtime, clock, 3)  # 轮询动作完成
    assert executor.calls[0]["action"] == {"type": "tap", "x": 0.4, "y": 0.6}
    actions = _events(session, "jev_action")
    assert actions[0]["extra"]["result"] == "success"
    assert actions[0]["extra"]["action"] == {"id": "hit", "label": "点 hit", "kind": "tap"}
    assert runtime.status()["step"] == 1
    runtime.shutdown()


def test_tap_fixed_label_executes(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, _session, executor, clock = _runtime(tmp_path)
    runtime.start(None, _automation([_tap_label("hit", "enemy")]), FakeClient())
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls[0]["action"] == {"type": "tap", "target": "enemy"}
    runtime.shutdown()


def test_tap_answer_element_resolves_snapshot_coordinates(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, _session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("target", "e1", 0.9)]])
    runtime.start(None, _automation([_tap_answer("target")], [_elements_question("target")]), client)
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls[0]["action"] == {"type": "tap", "x": 0.25, "y": 0.35}
    runtime.shutdown()


def test_swipe_between_two_answer_cells(tmp_path: Path, detections: dict[str, Any]) -> None:
    """消消乐换格：起点和终点都来自两个元素选择题，滑到另一格。"""
    runtime, _session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("from_cell", "e1", 0.9), ("to_cell", "e2", 0.9)]])
    swap = {
        "id": "swap",
        "label": "交换",
        "kind": "swipe",
        "from": {"kind": "answer", "questionId": "from_cell"},
        "to": {"kind": "answer", "questionId": "to_cell"},
    }
    runtime.start(
        None,
        _automation([swap], [_elements_question("from_cell"), _elements_question("to_cell")]),
        client,
    )
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls[0]["action"] == {
        "type": "swipe",
        "x": 0.25,
        "y": 0.35,
        "to": [0.65, 0.45],
        "duration_ms": 300,
    }
    runtime.shutdown()


def test_swipe_same_cell_is_rejected(tmp_path: Path, detections: dict[str, Any]) -> None:
    """两个问题都选 e1 时不能发原地滑动，记 no_target。"""
    runtime, session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("from_cell", "e1", 0.9), ("to_cell", "e1", 0.9)]])
    swap = {
        "id": "swap",
        "label": "交换",
        "kind": "swipe",
        "from": {"kind": "answer", "questionId": "from_cell"},
        "to": {"kind": "answer", "questionId": "to_cell"},
    }
    runtime.start(
        None,
        _automation([swap], [_elements_question("from_cell"), _elements_question("to_cell")]),
        client,
    )
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls == []
    actions = _events(session, "jev_action")
    assert actions[0]["extra"]["result"] == "no_target"
    runtime.shutdown()


def test_wait_action_executes(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, _session, executor, clock = _runtime(tmp_path)
    runtime.start(None, _automation([_wait_action("wait", ms=75)]), FakeClient())
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls[0]["action"] == {"type": "delay", "duration_ms": 75}
    runtime.shutdown()


def test_swipe_direction_from_answer(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, _session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("dir", "left", 0.9)]])
    runtime.start(None, _automation([_swipe_answer("dir")], [_direction_question("dir")]), client)
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert executor.calls[0]["action"] == {
        "type": "swipe",
        "x": 0.5,
        "y": 0.5,
        "to": [0.15, 0.5],
        "duration_ms": 300,
    }
    runtime.shutdown()


def test_missing_element_records_no_target(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("target", "e99", 0.9)]])
    runtime.start(None, _automation([_tap_answer("target")], [_elements_question("target")]), client)
    _tick(runtime, clock, 1)
    _tick(runtime, clock, 2)
    assert executor.calls == []
    actions = _events(session, "jev_action")
    assert actions[0]["extra"]["result"] == "no_target"
    # 下一轮 state.last_action 带上结果
    assert client.calls[1]["state"]["last_action"] == {"id": "hit", "label": "点选中的元素", "result": "no_target"}
    runtime.shutdown()


def test_low_confidence_skips_action_and_reports_last_action(
    tmp_path: Path, detections: dict[str, Any]
) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("next_action", "hit", 0.2)]])
    runtime.start(
        None,
        _automation([_tap_point("hit"), _wait_action("wait")], confidence=0.8),
        client,
    )
    _tick(runtime, clock, 1)
    _tick(runtime, clock, 2)
    assert executor.calls == []
    actions = _events(session, "jev_action")
    assert actions[0]["extra"]["result"] == "low_confidence"
    assert client.calls[1]["state"]["last_action"] == {"id": "hit", "label": "点 hit", "result": "low_confidence"}
    runtime.shutdown()


def test_unknown_action_answer_is_skipped(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("next_action", "nope", 0.9)]])
    runtime.start(None, _automation([_tap_point("hit"), _wait_action("wait")]), client)
    _tick(runtime, clock, 1)
    _tick(runtime, clock, 2)
    assert executor.calls == []
    assert _events(session, "jev_action")[0]["extra"]["result"] == "unknown_action"
    runtime.shutdown()


def test_action_failure_is_reported(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    executor.result = Status.FAILURE
    executor.last_error = "设备忙"
    runtime.start(None, _automation([_tap_point()]), FakeClient())
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    action = _events(session, "jev_action")[0]
    assert action["extra"]["result"] == "failure"
    assert "设备忙" in action["message"]
    runtime.shutdown()


# --------------------------------------------------------------------------- #
# 停止条件
# --------------------------------------------------------------------------- #


def test_stop_question_probability_stops_run(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    client = FakeClient([[("danger", "yes", 0.9)]])
    automation = _automation(
        [_wait_action()],
        [_noul("danger")],
        stop={"questionId": "danger", "threshold": 0.8},
    )
    runtime.start(None, automation, client)
    _tick(runtime, clock, 1)
    _tick(runtime, clock, 2)
    stopped = _events(session, "jev_stopped")
    assert len(stopped) == 1
    assert "停止条件已触发" in stopped[0]["message"]
    assert runtime.status()["status"] == "stopped"
    assert session.running is False
    assert executor.closed == 1
    assert executor.calls == []
    runtime.shutdown()


def test_max_steps_stops_after_last_action(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    runtime.start(None, _automation([_tap_point()], max_steps=1), FakeClient())
    for index in (1, 2, 3):
        _tick(runtime, clock, index)
    assert len(executor.calls) == 1
    stopped = _events(session, "jev_stopped")
    assert len(stopped) == 1
    assert "最大步数 1" in stopped[0]["message"]
    assert runtime.status()["status"] == "stopped"
    runtime.shutdown()


def test_user_stop_is_precise_and_emits_once(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, clock = _runtime(tmp_path)
    status = runtime.start(None, _automation([_wait_action()]), FakeClient())
    _tick(runtime, clock, 1)
    wrong_root = runtime.stop("/another/workflow")
    assert wrong_root["running"] is True
    wrong_run = runtime.stop(None, run_id="not-this-run")
    assert wrong_run["running"] is True
    assert _events(session, "jev_stopped") == []

    stopped = runtime.stop(None, run_id=status["runId"])
    assert stopped["running"] is False
    assert stopped["status"] == "stopped"
    assert len(_events(session, "jev_stopped")) == 1
    assert executor.closed == 1
    runtime.stop()
    assert len(_events(session, "jev_stopped")) == 1
    runtime.shutdown()


def test_worker_error_publishes_error_status(tmp_path: Path, detections: dict[str, Any]) -> None:
    class BrokenClient:
        def complete(self, state: dict[str, Any], questions: dict[str, dict[str, Any]]) -> JevResult:
            raise RuntimeError("boom")

    runtime, session, executor, clock = _runtime(tmp_path)
    runtime.start(None, _automation([_wait_action()]), BrokenClient())
    _tick(runtime, clock, 1)
    _tick(runtime, clock, 2)
    assert runtime.status()["status"] == "error"
    assert "boom" in (runtime.status()["error"] or "")
    stopped = _events(session, "jev_stopped")
    assert stopped[0]["extra"]["error"] == "boom"
    assert session.running is False
    assert executor.closed == 1
    runtime.shutdown()


def test_close_failure_blocks_restart(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, executor, _clock = _runtime(tmp_path)
    runtime.start(None, _automation([_wait_action()]), FakeClient())
    executor.close_ok = False
    stopped = runtime.stop()
    assert stopped["status"] == "error"
    assert GATE_BLOCKED_MESSAGE in (stopped["error"] or "")
    event = _events(session, "jev_stopped")[0]
    assert event["extra"]["gateBlocked"] is True
    with pytest.raises(RuntimeError, match="未确认"):
        runtime.start(None, _automation([_wait_action()]), FakeClient())


# --------------------------------------------------------------------------- #
# worker 不阻塞帧循环
# --------------------------------------------------------------------------- #


def test_async_worker_does_not_block_tick(tmp_path: Path, detections: dict[str, Any]) -> None:
    runtime, session, _executor, clock = _runtime(tmp_path, synchronous=False)
    client = _BlockingClient()
    runtime.start(None, _automation([_wait_action()], recognizers=("enemy",)), client)
    started = time.monotonic()
    clock.advance(0.01)
    runtime.tick(_frame(1))
    elapsed = time.monotonic() - started
    assert elapsed < 0.5
    assert client.started.wait(1.0)
    assert _events(session, "jev_decision")
    client.release.set()

    deadline = time.monotonic() + 2.0
    index = 2
    while time.monotonic() < deadline and not _events(session, "jev_answer"):
        clock.advance(0.01)
        runtime.tick(_frame(index))
        index += 1
        time.sleep(0.005)
    assert _events(session, "jev_answer"), "worker 的答案没有回到 tick"
    runtime.shutdown()
