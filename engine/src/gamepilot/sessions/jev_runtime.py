"""Jev 自动化运行：把「Jev 决策 → 动作」接进设备的唯一执行帧循环。

职责边界（会话侧生命周期/事件/状态；HTTP 在 `jev_client.py`，动作执行复用
`core/policy_execution.PolicySkillExecutor`）：

- 一台设备同一时刻**只有一份 Jev run**；与步骤链/状态机 run、策略树运行双向互斥。
- 每帧推进一拍：最新帧 → 该 run 的识别投影（只认 confirmed 命中，复用
  `project_detections`）→ 组装 `state`（goal / step / elements / last_action）→
  在**独立 worker 线程**里调 Jev（HTTP 慢不阻塞帧循环；一次只允许一个在途决策）。
- 答案回来后：`next_action` 选动作、置信度闸门、target/direction 绑定（answer 值是
  元素 id 或方向字符串）、找不到元素记 `no_target`；动作交给可取消的串行执行器，
  tick 只轮询（不会被一次滑动/长按阻塞）。
- 停止：stop 问题概率 ≥ threshold / 达到 maxSteps / 用户 stop / 手动输入接管 /
  设备断开；收尾失败（动作线程 join 超时）→ `error` 可见并禁止再次启动。
- 运行态事件走现有 `engine.event` 通道：`jev_started` / `jev_decision` / `jev_answer` /
  `jev_action` / `jev_stopped`，都带 `deviceId` / `workflowRoot` / `extra.runId` /
  `seq` / `ts`（`seq` 用 `TraceBuffer.next_seq()` 的会话级序列）。
"""

from __future__ import annotations

import contextlib
import copy
import logging
import math
import threading
import time
import uuid
from typing import Any

from ..core.flow.flow_blocks import as_int as _as_int
from ..core.frame import Frame
from ..core.graph import Graph
from ..core.policy.policy_engine import Status
from ..core.policy.policy_execution import PolicySkillExecutor, project_detections
from ..core.recognizer import VoteFilter, perceive_all
from ..core.trace import TraceEvent
from ..jev.client import JevResult
from ..jev.config import MAX_ELEMENT_OPTIONS, NEXT_ACTION_QUESTION_ID, SWIPE_DIRECTIONS, normalize_automation
from ..project import Project
from .models import _load_graph

logger = logging.getLogger("gamepilot.jev")

#: 会话状态值（前端契约：idle / running / stopped / error）
STATE_IDLE = "idle"
STATE_RUNNING = "running"
STATE_STOPPED = "stopped"
STATE_ERROR = "error"
#: 收尾没确认时禁止重启的原因（status.error 里原样给出）
GATE_BLOCKED_MESSAGE = "上一次停止未确认：Jev 动作线程没有退出（设备输入可能未释放），请重连设备后再运行 Jev"
#: 滑动默认距离（归一化）与时长（毫秒）
SWIPE_DISTANCE = 0.35
SWIPE_DURATION_MS = 300
#: 没有 `from` 时滑动的起点（屏幕中心）
DEFAULT_SWIPE_FROM = (0.5, 0.5)
#: `next_action` 问题的提示语
NEXT_ACTION_INSTRUCTIONS = "选择下一步要执行的动作。"

#: `_teardown_locked` 的返回值：等锁外再发，避免 stdout 背压拖死 stop/tick。
#: 字段顺序：(type, node, message, extra, runId, workflowRoot) —— 身份在锁内固化，
#: 锁外 emit 时不会再被并发的 start 改写成新 run 的 id/root。
_EventSpec = tuple[str, str, str, dict[str, Any], str | None, str]


class _JevWorld:
    """`PolicySkillExecutor` 需要的只读世界视图（黑板 + 当前时间）。"""

    def __init__(self, blackboard: dict[str, Any], now: float) -> None:
        self._blackboard = blackboard
        self.now = now

    def get(self, key: str, default: Any = None) -> Any:
        return self._blackboard.get(key, default)


class JevRuntime:
    """一台设备上的 Jev 运行器（DeviceSession 持有，RPC/帧循环调用）。"""

    def __init__(
        self,
        session: Any,
        *,
        clock: Any = time.monotonic,
        synchronous: bool = False,
        executor_factory: Any = None,
    ) -> None:
        self.session = session
        self._lock = threading.RLock()
        #: 间隔/等待用时钟（测试注入假时钟，生产用 monotonic）
        self._clock = clock
        #: 测试开关：True 时决策在 tick 线程内执行（默认 False = worker 线程）
        self._synchronous = synchronous
        #: 测试注入：fake executor；生产用 `PolicySkillExecutor`
        self._executor_factory = executor_factory
        self._client: Any = None
        self._automation: dict[str, Any] | None = None
        self._recognizers: dict[str, Any] = {}
        self._graph: Graph | None = None
        self._root = ""
        self._run_id: str | None = None
        self._error: str | None = None
        self._state = STATE_IDLE
        self._step = 0
        self._blackboard: dict[str, Any] = {}
        self._projected: set[str] = set()
        #: 这一拍的全部确认命中（同一 label 可能有多个格子）
        self._element_detections: list[Any] = []
        self._vote: VoteFilter | None = None
        self._last_index = -1
        self._cancel = threading.Event()
        #: 停止收尾失败（worker 没退出）后禁止再启动：闸门没确认，不能再发输入
        self._gate_blocked: str | None = None
        #: 正在收尾（取消/等动作线程退出）：active 仍为 True，别的自动 run 不能趁机启动
        self._draining = False
        #: 调度：上一次决策发起的时刻 / 是否有在途决策 / worker 回来的结果
        self._last_decision_at: float | None = None
        self._inflight = False
        self._reply: tuple[str, Any] | None = None
        #: 这次决策发出时的元素快照（answer 值是元素 id，必须按**当时**那份解析）
        self._elements_by_id: dict[str, dict[str, Any]] = {}
        #: 正在执行的动作（在 PolicySkillExecutor 里跑）：{action, nodeId, config}
        self._pending: dict[str, Any] | None = None
        #: 上一轮动作结果（下一轮 state.last_action）
        self._last_action: dict[str, Any] | None = None
        #: 已经提示过「没有可选元素」；避免每拍刷同一条日志，元素恢复后重置
        self._no_elements_notified = False
        self._executor: Any = None
        #: 锁外可读的运行态快照（status 轮询不能等慢识别/HTTP）
        self._snapshot: dict[str, Any] = self._snapshot_of()

    # ------------------------------------------------------------------ #
    # 查询
    # ------------------------------------------------------------------ #

    @property
    def active(self) -> bool:
        """Jev 是否占用这台设备（运行中 / 正在收尾 / 收尾未确认闸门）。"""
        return self._state == STATE_RUNNING or self._draining or bool(self._gate_blocked)

    @property
    def running(self) -> bool:
        return self._state == STATE_RUNNING

    @property
    def workflow_root(self) -> str:
        return self._root

    def status(self, workflow_root: str | None = None) -> dict[str, Any]:
        """`{running, workflowRoot, runId, status, step, error}`（不持运行锁）。"""
        requested = self.session._root_key(workflow_root or self.session.project.root)
        snapshot = self._snapshot
        return {
            "running": bool(snapshot["running"]),
            "workflowRoot": snapshot["workflowRoot"] or requested,
            "runId": snapshot["runId"],
            "status": snapshot["status"],
            "step": int(snapshot["step"]),
            "error": snapshot["error"],
        }

    def _snapshot_of(self) -> dict[str, Any]:
        return {
            "running": self._state == STATE_RUNNING or self._draining,
            "workflowRoot": self._root,
            "runId": self._run_id,
            "status": self._state,
            "step": self._step,
            "error": self._error,
        }

    def _publish_locked(self) -> None:
        self._snapshot = self._snapshot_of()

    # ------------------------------------------------------------------ #
    # 生命周期
    # ------------------------------------------------------------------ #

    def start(
        self,
        workflow_root: str | None,
        automation: dict[str, Any],
        client: Any,
    ) -> dict[str, Any]:
        """加载该工作流的 Jev 配置并开始连续决策；已有 run/策略/工作流时明确报错。"""
        automation = normalize_automation(automation)
        root = self.session._root_key(workflow_root or self.session.project.root)
        with self.session._lifecycle_lock:
            if self.session._stop.is_set():
                raise RuntimeError("会话已关闭，不能开始 Jev")
            if self._gate_blocked:
                raise RuntimeError(self._gate_blocked)
            with self._lock:
                if self._state == STATE_RUNNING or self._draining:
                    raise RuntimeError("Jev 已在运行，请先停止")
            if not root:
                raise RuntimeError("还没有选择脚本（工作流）")
            if self.session._manual_touch:
                raise RuntimeError("手动输入占用中，不能开始 Jev（松手后再试）")
            policy = getattr(self.session, "policy", None)
            if policy is not None and policy.active:
                raise RuntimeError("策略正在运行，请先停止策略")
            if self.session.running or self.session._any_running():
                raise RuntimeError("已有工作流在运行，请先停止")
            graph = self._load_graph_for(root)
            recognizers = self._select_recognizers(graph, automation)
            executor = self._make_executor(graph)
            vote = max(1, _as_int(graph.default("vote", 2), 2))
            with self._lock:
                # 复核：加载 graph/建执行器期间 tick 异常收尾或 close 超时可能已把闸门关上。
                if self.session._stop.is_set():
                    raise RuntimeError("会话已关闭，不能开始 Jev")
                if self._gate_blocked:
                    raise RuntimeError(self._gate_blocked)
                if self._state == STATE_RUNNING or self._draining:
                    raise RuntimeError("Jev 已在运行，请先停止")
                self._client = client
                self._automation = automation
                self._recognizers = recognizers
                self._graph = graph
                self._root = root
                self._run_id = uuid.uuid4().hex
                self._error = None
                self._state = STATE_RUNNING
                self._step = 0
                self._blackboard = {}
                self._projected = set()
                self._element_detections = []
                self._vote = VoteFilter(vote)
                self._last_index = -1
                self._cancel = threading.Event()
                self._last_decision_at = None
                self._inflight = False
                self._reply = None
                self._elements_by_id = {}
                self._pending = None
                self._last_action = None
                self._no_elements_notified = False
                self._executor = executor
                self._publish_locked()
                started = ("jev_started", "", "Jev 开始运行", {}, self._run_id, root)
            # Jev 运行期间 `session.running` 也置位（工作流/策略/自动触发据此拒绝并发）。
            self.session.running = True
            self._emit_event(*started)
            return self.status(root)

    def request_stop(self, workflow_root: str | None = None, run_id: str | None = None) -> None:
        """只发取消信号（不持运行锁、不等 tick）。"""
        requested = self.session._root_key(workflow_root) if workflow_root else ""
        if self._state != STATE_RUNNING:
            return
        if requested and self._root and requested != self._root:
            return
        if run_id and self._run_id and run_id != self._run_id:
            return
        self._cancel.set()
        executor = self._executor
        if executor is not None:
            executor.request_stop()

    def stop(
        self,
        workflow_root: str | None = None,
        *,
        run_id: str | None = None,
        reason: str = "已停止",
    ) -> dict[str, Any]:
        """停止 Jev：先信号、再收尾；`workflow_root` / `run_id` 不匹配时不会误停。"""
        requested = self.session._root_key(workflow_root) if workflow_root else ""
        self.request_stop(workflow_root, run_id)
        event: _EventSpec | None = None
        with self.session._lifecycle_lock:
            with self._lock:
                if self._state != STATE_RUNNING:
                    return self.status(workflow_root)
                if requested and requested != self._root:
                    return self.status(workflow_root)
                if run_id and self._run_id and run_id != self._run_id:
                    return self.status(workflow_root)
                self._cancel.set()
                if self._executor is not None:
                    self._executor.request_stop()
                event = self._teardown_locked(STATE_STOPPED, reason)
            if event is not None:
                self._emit_event(*event)
        return self.status(workflow_root)

    def shutdown(self) -> None:
        """会话关闭 / 设备断开：必取消（不抛异常、不在关闭通道后再等事件写入）。"""
        self.request_stop()
        event: _EventSpec | None = None
        with contextlib.suppress(Exception), self.session._lifecycle_lock:
            with self._lock:
                if self._state == STATE_RUNNING:
                    event = self._teardown_locked(STATE_STOPPED, "会话已关闭")
            if event is not None:
                self._emit_event(*event)

    # ------------------------------------------------------------------ #
    # 帧循环
    # ------------------------------------------------------------------ #

    def tick(self, frame: Frame) -> None:
        """每帧一拍：识别/投影/调度/答案处理都在这里，设备动作在 executor worker 里。"""
        if self._state != STATE_RUNNING:
            return
        if self.session._manual_touch:
            # 手动输入接管：直接停 Jev，避免迟到的自动动作和用户抢输入。
            event: _EventSpec | None = None
            with self._lock:
                if self._state == STATE_RUNNING:
                    self._cancel.set()
                    if self._executor is not None:
                        self._executor.request_stop()
                    event = self._teardown_locked(STATE_STOPPED, "手动输入接管，Jev 已停止")
            if event is not None:
                self._emit_event(*event)
            return
        if self._last_index >= 0 and frame.index <= self._last_index:
            return
        self._last_index = frame.index
        recognizers = self._recognizers
        vote = self._vote
        if vote is None:
            return
        # 感知不持运行锁：慢识别器不能把 stop / status 卡住。
        try:
            detections = perceive_all(recognizers, frame, vote)
            best: dict[str, Any] = {}
            for detection in detections:
                current = best.get(detection.label)
                if current is None or float(detection.score) > float(current.score):
                    best[detection.label] = detection
            projected = project_detections(self._blackboard, best, self._projected)
            self._element_detections = [
                detection for detection in detections if getattr(detection, "state", "confirmed") == "confirmed"
            ]
        except Exception as error:
            logger.exception("Jev 感知异常（%s）", self._root)
            message = str(error) or error.__class__.__name__
            event = self._fail(message, message)
            if event is not None:
                self._emit_event(*event)
            return
        self._projected = projected
        events: list[_EventSpec] = []
        with self._lock:
            if self._state != STATE_RUNNING:
                return
            if self._cancel.is_set():
                events.append(self._teardown_locked(STATE_STOPPED, "已停止"))
            else:
                events.extend(self._advance_locked())
                # 状态快照每拍提交：status 轮询要能看到最新 step / 运行态（不持锁外字段）。
                self._publish_locked()
        for spec in events:
            self._emit_event(*spec)

    # ------------------------------------------------------------------ #
    # 一拍里的推进
    # ------------------------------------------------------------------ #

    def _advance_locked(self) -> list[_EventSpec]:
        """动作轮询 → 答案处理 → 下一次决策调度（持运行锁）。"""
        events: list[_EventSpec] = []
        elements = self._collect_elements_locked()
        if self._pending is not None:
            status = self._poll_pending_locked()
            if status is Status.RUNNING:
                return events
            events.append(self._finish_pending_locked(status))
        elif self._inflight:
            return events
        elif self._reply is not None:
            events.extend(self._handle_reply_locked())
            if self._state != STATE_RUNNING or self._pending is not None:
                return events
        events.extend(self._schedule_locked(elements))
        return events

    def _poll_pending_locked(self) -> Status:
        pending = self._pending
        assert pending is not None
        action = pending["action"]
        node_id = pending["nodeId"]
        world = _JevWorld(self._blackboard, self._clock())
        return self._executor.run_node(action, world, node_id)

    def _finish_pending_locked(self, status: Status) -> _EventSpec:
        pending = self._pending
        assert pending is not None
        self._pending = None
        config = pending["config"]
        success = status is Status.SUCCESS
        result = "success" if success else "failure"
        message = "" if success else (getattr(self._executor, "last_error", "") or "动作执行失败")
        self._last_action = {"id": config["id"], "label": config["label"], "result": result}
        return self._action_event(config, result, message)

    def _handle_reply_locked(self) -> list[_EventSpec]:
        reply = self._reply
        self._reply = None
        assert reply is not None
        kind, payload = reply
        automation = self._automation or {}
        actions = automation.get("actions") or []
        if kind == "error":
            message = f"Jev 决策失败：{payload}"
            return [self._teardown_locked(STATE_ERROR, message, error=str(payload))]
        result = payload if isinstance(payload, JevResult) else JevResult(str(payload), (), {})
        self._step += 1
        confidence = self._decision_confidence(result, actions)
        events: list[_EventSpec] = [
            (
                "jev_answer",
                "",
                "",
                {
                    "step": self._step,
                    "answers": [
                        {"questionId": answer.question_id, "value": answer.value, "confidence": answer.confidence}
                        for answer in result.answers
                    ],
                    "confidence": confidence,
                    "usage": dict(result.usage),
                },
                self._run_id,
                self._root,
            )
        ]
        stop = automation.get("stop")
        if isinstance(stop, dict):
            answer = result.answer_for(str(stop.get("questionId") or ""))
            threshold = float(stop.get("threshold") or 0.0)
            if answer is not None and answer.confidence >= threshold:
                message = f"停止条件已触发（{answer.question_id} 概率 {answer.confidence:.2f} ≥ {threshold:.2f}）"
                events.append(self._teardown_locked(STATE_STOPPED, message))
                return events
        if not actions:
            self._last_action = {"id": "", "label": "", "result": "no_action"}
            events.append(self._action_event(None, "no_action", "没有可执行动作"))
            return events
        skipped: tuple[str, str, str] | None = None
        chosen: dict[str, Any] | None
        if len(actions) == 1:
            chosen = actions[0]
        else:
            answer = result.answer_for(NEXT_ACTION_QUESTION_ID)
            if answer is None:
                skipped = ("", "", "no_answer")
                chosen = None
            else:
                chosen = next((action for action in actions if str(action.get("id")) == answer.value), None)
                if chosen is None:
                    skipped = (answer.value, answer.value, "unknown_action")
                elif answer.confidence < float(automation.get("confidence") or 0.0):
                    skipped = (str(chosen["id"]), str(chosen["label"]), "low_confidence")
        if skipped is not None or chosen is None:
            action_id, label, reason = skipped or ("", "", "no_action")
            self._last_action = {"id": action_id, "label": label, "result": reason}
            explanation = {
                "low_confidence": "答案置信度低于阈值，不执行动作",
                "unknown_action": "答案不是配置里的动作",
                "no_answer": "没有拿到下一步动作的答案",
            }.get(reason, "没有可执行动作")
            events.append(self._action_event({"id": action_id, "label": label, "kind": ""}, reason, explanation))
            return events
        bound = self._bind_action(chosen, result, self._elements_by_id)
        if bound is None:
            self._last_action = {"id": chosen["id"], "label": chosen["label"], "result": "no_target"}
            events.append(
                self._action_event(
                    chosen,
                    "no_target",
                    "答案绑定的元素不存在，或滑动起点和终点是同一个格子",
                )
            )
            return events
        self._pending = {
            "action": bound,
            "nodeId": f"jev:{chosen['id']}",
            "config": chosen,
        }
        return events

    def _schedule_locked(self, elements: list[dict[str, Any]]) -> list[_EventSpec]:
        automation = self._automation or {}
        max_steps = int(automation.get("maxSteps") or 0)
        if self._step >= max_steps:
            return [self._teardown_locked(STATE_STOPPED, f"已达到最大步数 {max_steps}")]
        interval = max(0.0, float(automation.get("intervalMs") or 0) / 1000.0)
        last = self._last_decision_at
        if last is not None and self._clock() - last < interval:
            return []
        if self._needs_elements() and not elements:
            if self._no_elements_notified:
                return []
            self._no_elements_notified = True
            self._last_action = {"id": "", "label": "", "result": "no_elements"}
            return [
                self._action_event(
                    None,
                    "no_elements",
                    "画面里还没有识别到可选元素：检查识别器是否命中、YOLO 是否在跑",
                )
            ]
        self._no_elements_notified = False
        return self._submit_locked(elements)

    def _needs_elements(self) -> bool:
        """配置里是否有「画面元素」选择题；没有元素时不能发空 choice。"""
        for question in (self._automation or {}).get("questions") or []:
            if str(question.get("type")) != "choice":
                continue
            options = question.get("options") or {}
            if str(options.get("kind")) == "elements":
                return True
        return False

    def _submit_locked(self, elements: list[dict[str, Any]]) -> list[_EventSpec]:
        automation = self._automation or {}
        client = self._client
        run_id = self._run_id
        if client is None or run_id is None:
            return []
        snapshot = [dict(element) for element in elements[:MAX_ELEMENT_OPTIONS]]
        state = {
            "goal": str(automation.get("goal") or ""),
            "step": self._step,
            "elements": snapshot,
            "last_action": copy.deepcopy(self._last_action),
        }
        questions = self._build_questions(snapshot)
        self._elements_by_id = {str(element["id"]): dict(element) for element in snapshot}
        self._inflight = True
        self._last_decision_at = self._clock()
        event = (
            "jev_decision",
            "",
            "",
            {
                "step": self._step,
                "questionIds": list(questions),
                "elementIds": [str(element["id"]) for element in snapshot],
            },
            run_id,
            self._root,
        )
        self._run_decision_async(client, run_id, state, questions)
        return [event]

    def _run_decision_async(
        self,
        client: Any,
        run_id: str,
        state: dict[str, Any],
        questions: dict[str, dict[str, Any]],
    ) -> None:
        """默认在 worker 线程里调 Jev；测试的 synchronous 模式直接在当前线程算。"""
        if self._synchronous:
            self._run_decision(client, run_id, state, questions)
            return
        thread = threading.Thread(
            target=self._run_decision,
            args=(client, run_id, state, questions),
            name=f"jev-{getattr(self.session, 'device_id', 'device')}",
            daemon=True,
        )
        thread.start()

    def _run_decision(
        self,
        client: Any,
        run_id: str,
        state: dict[str, Any],
        questions: dict[str, dict[str, Any]],
    ) -> None:
        try:
            result = client.complete(state, questions)
        except Exception as error:
            reply: tuple[str, Any] = ("error", str(error) or error.__class__.__name__)
        else:
            reply = ("ok", result)
        with self._lock:
            # 停止/重开后旧 worker 的结果必须丢弃（不能污染新 run 的下一拍）。
            if self._state != STATE_RUNNING or self._run_id != run_id or self._cancel.is_set():
                return
            self._reply = reply
            self._inflight = False

    # ------------------------------------------------------------------ #
    # 元素 / 问题 / 动作绑定
    # ------------------------------------------------------------------ #

    def _collect_elements_locked(self) -> list[dict[str, Any]]:
        automation = self._automation or {}
        wanted = {str(label) for label in automation.get("recognizers") or []}
        elements: list[dict[str, Any]] = []
        for detection in self._element_detections:
            label = str(getattr(detection, "label", ""))
            if label not in wanted:
                continue
            rect = getattr(detection, "rect", None)
            if rect is None:
                continue
            try:
                x = round(float(rect.cx), 6)
                y = round(float(rect.cy), 6)
                score_value = round(float(getattr(detection, "score", 0.0)), 4)
            except (TypeError, ValueError):
                continue
            elements.append(
                {
                    "id": f"e{len(elements) + 1}",
                    "label": label,
                    "x": x,
                    "y": y,
                    "score": score_value,
                }
            )
            if len(elements) >= MAX_ELEMENT_OPTIONS:
                break
        return elements

    def _build_questions(self, elements: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        """组装 TypeSafe System One 的 questions（**字典**：questionId → 问题）。"""
        automation = self._automation or {}
        actions = automation.get("actions") or []
        questions: dict[str, dict[str, Any]] = {}
        # 至少要有 1 个问题（否则服务端 400）。只有一个动作且没有其它问题时，也补一个单选项
        # 的 next_action，保证请求合法。
        if actions and (len(actions) > 1 or not (automation.get("questions") or [])):
            questions[NEXT_ACTION_QUESTION_ID] = {
                "type": "choice",
                "instructions": NEXT_ACTION_INSTRUCTIONS,
                "options": [{"value": str(action["id"]), "label": str(action["label"])} for action in actions],
            }
        for question in automation.get("questions") or []:
            kind = str(question.get("type"))
            question_id = str(question["id"])
            if kind == "noul":
                questions[question_id] = {
                    "type": "noul",
                    "instructions": str(question["instructions"]),
                }
                continue
            options = question.get("options") or {}
            if str(options.get("kind")) == "fixed":
                items = [
                    {"value": str(item["value"]), "label": str(item["label"])} for item in options.get("items") or []
                ]
            else:
                items = [
                    {
                        "value": str(element["id"]),
                        "label": f"{element['label']}（x={element['x']:.3f}, y={element['y']:.3f}）",
                    }
                    for element in elements
                ]
            questions[question_id] = {
                "type": "choice",
                "instructions": str(question["instructions"]),
                "options": items,
            }
        return questions

    def _decision_confidence(self, result: JevResult, actions: list[dict[str, Any]]) -> float:
        """`jev_answer.confidence`：下一步动作的置信度（没有 next_action 时取最大值）。"""
        answer = result.answer_for(NEXT_ACTION_QUESTION_ID)
        if answer is not None:
            return float(answer.confidence)
        if len(actions) == 1:
            return 1.0
        return result.max_confidence()

    def _bind_action(
        self,
        config: dict[str, Any],
        result: JevResult,
        elements: dict[str, dict[str, Any]],
    ) -> dict[str, Any] | None:
        """把配置里的动作 + 答案绑定翻译成 `PolicySkillExecutor` 的动作字典。"""
        kind = str(config.get("kind") or "")
        if kind == "wait":
            return {"type": "delay", "duration_ms": int(config.get("ms") or 0)}
        if kind == "tap" or kind == "long_press":
            target = self._resolve_target(config.get("target") or {}, result, elements)
            if target is None:
                return None
            action_type = "tap" if kind == "tap" else "long_press"
            if target[0] == "point":
                bound: dict[str, Any] = {"type": action_type, "x": target[1][0], "y": target[1][1]}
            else:
                bound = {"type": action_type, "target": target[1]}
            if kind == "long_press":
                bound["duration_ms"] = int(config.get("duration_ms") or 600)
            return bound
        if kind == "swipe":
            start: tuple[float, float] | None = None
            from_config = config.get("from")
            if isinstance(from_config, dict) and from_config:
                start = self._resolve_from_point(from_config, result, elements)
                if start is None:
                    return None
            if start is None:
                start = DEFAULT_SWIPE_FROM
            to_config = config.get("to")
            if isinstance(to_config, dict) and to_config:
                target = self._resolve_target(to_config, result, elements)
                if target is None or target[0] != "point":
                    return None
                end = (float(target[1][0]), float(target[1][1]))
            else:
                direction = self._resolve_direction(config.get("direction") or {}, result)
                if direction is None:
                    return None
                dx, dy = _DIRECTION_VECTORS[direction]
                end = (_clamp(start[0] + dx * SWIPE_DISTANCE), _clamp(start[1] + dy * SWIPE_DISTANCE))
            if abs(end[0] - start[0]) < 1e-6 and abs(end[1] - start[1]) < 1e-6:
                # 起终点绑到同一个格子（Jev 有时会两个问题都选 e1）：不发改成 no_target
                return None
            return {
                "type": "swipe",
                "x": round(start[0], 6),
                "y": round(start[1], 6),
                "to": [round(end[0], 6), round(end[1], 6)],
                "duration_ms": SWIPE_DURATION_MS,
            }
        if kind == "key":
            return {"type": "key", "name": str(config.get("name") or "")}
        if kind == "text":
            return {"type": "text", "text": str(config.get("text") or "")}
        return None

    def _resolve_target(
        self,
        target: dict[str, Any],
        result: JevResult,
        elements: dict[str, dict[str, Any]],
    ) -> tuple[str, Any] | None:
        """返回 `("point", (x, y))` / `("label", label)`；解析不了返回 None（= no_target）。"""
        kind = str(target.get("kind") or "")
        if kind == "fixed-point":
            try:
                return ("point", (float(target["x"]), float(target["y"])))
            except (KeyError, TypeError, ValueError):
                return None
        if kind == "fixed-label":
            label = str(target.get("label") or "").strip()
            return ("label", label) if label else None
        if kind == "answer":
            answer = result.answer_for(str(target.get("questionId") or ""))
            if answer is None:
                return None
            element = elements.get(answer.value)
            if element is None:
                return None
            return ("point", (float(element["x"]), float(element["y"])))
        return None

    def _resolve_from_point(
        self,
        target: dict[str, Any],
        result: JevResult,
        elements: dict[str, dict[str, Any]],
    ) -> tuple[float, float] | None:
        """滑动起点：fixed-label 用**当前这一拍**的投影坐标，其余按 target 语义解析。"""
        resolved = self._resolve_target(target, result, elements)
        if resolved is None:
            return None
        if resolved[0] == "point":
            return resolved[1]
        coords = self._blackboard.get(f"coords.{resolved[1]}")
        if not isinstance(coords, (list, tuple)) or len(coords) != 2:
            return None
        try:
            return (float(coords[0]), float(coords[1]))
        except (TypeError, ValueError):
            return None

    def _resolve_direction(self, direction: dict[str, Any], result: JevResult) -> str | None:
        kind = str(direction.get("kind") or "")
        if kind == "fixed":
            value = str(direction.get("value") or "").strip().lower()
            return value if value in SWIPE_DIRECTIONS else None
        if kind == "answer":
            answer = result.answer_for(str(direction.get("questionId") or ""))
            if answer is None:
                return None
            value = answer.value.strip().lower()
            return value if value in SWIPE_DIRECTIONS else None
        return None

    # ------------------------------------------------------------------ #
    # 内部
    # ------------------------------------------------------------------ #

    def _make_executor(self, graph: Graph) -> Any:
        if self._executor_factory is not None:
            return self._executor_factory(self.session)
        return PolicySkillExecutor(
            self.session.controller,
            dict(graph.defaults),
            input_guard=self.session._automatic_input,
        )

    def _load_graph_for(self, root: str) -> Graph:
        if self.session._same_root(root, self.session.project.root):
            with self.session.lock:
                return self.session.graph
        try:
            return _load_graph(Project(root=root))
        except Exception as error:
            raise RuntimeError(f"工作流「{root}」读不了（workflow.json / graph.json）：{error}") from error

    @staticmethod
    def _select_recognizers(graph: Graph, automation: dict[str, Any]) -> dict[str, Any]:
        wanted = [str(label) for label in automation.get("recognizers") or []]
        missing = [label for label in wanted if label not in graph.recognizers]
        if missing:
            raise RuntimeError(f"Jev 配置里的识别器不存在：{'、'.join(missing)}")
        return {label: graph.recognizers[label] for label in wanted}

    def _fail(self, message: str, error: str) -> _EventSpec | None:
        with self._lock:
            if self._state != STATE_RUNNING:
                return None
            return self._teardown_locked(STATE_ERROR, message, error=error)

    def _teardown_locked(self, state: str, message: str, *, error: str | None = None) -> _EventSpec:
        """取消/收尾动作线程 → 清状态 → 返回待发事件（锁外再 emit）。"""
        # 身份在清字段之前固化：锁外 emit 时即使新 run 已 start，也不会贴错 runId/root。
        run_id = self._run_id
        workflow_root = self._root
        executor = self._executor
        self._draining = True
        self._client = None
        self._automation = None
        self._recognizers = {}
        self._graph = None
        self._executor = None
        self._pending = None
        self._reply = None
        self._inflight = False
        self._elements_by_id = {}
        self._last_action = None
        self._no_elements_notified = False
        self._blackboard = {}
        self._projected = set()
        self._element_detections = []
        self._vote = None
        self._last_decision_at = None
        self._state = state
        if error is not None:
            self._error = error
        self.session.running = False
        close_ok = True
        if executor is not None:
            try:
                close_ok = executor.close()
            except Exception:
                logger.exception("Jev 动作线程收尾异常")
                close_ok = False
        extra: dict[str, Any] = {}
        if error:
            extra["error"] = error
        if not close_ok:
            # 闸门未确认：错误可见，并禁止再次启动（新 run 不能带着旧动作发输入）。
            self._gate_blocked = GATE_BLOCKED_MESSAGE
            self._state = STATE_ERROR
            self._error = GATE_BLOCKED_MESSAGE
            extra["error"] = GATE_BLOCKED_MESSAGE
            extra["gateBlocked"] = True
        self._draining = False
        self._publish_locked()
        return ("jev_stopped", "", message, extra, run_id, workflow_root)

    def _action_event(
        self,
        config: dict[str, Any] | None,
        result: str,
        message: str,
    ) -> _EventSpec:
        action = None
        if config is not None:
            action = {
                "id": str(config.get("id") or ""),
                "label": str(config.get("label") or ""),
                "kind": str(config.get("kind") or ""),
            }
        return (
            "jev_action",
            str(config.get("id") or "") if config is not None else "",
            message,
            {"step": self._step, "action": action, "result": result},
            self._run_id,
            self._root,
        )

    def _emit_event(
        self,
        type_: str,
        node: str = "",
        message: str = "",
        extra: dict[str, Any] | None = None,
        run_id: str | None = None,
        workflow_root: str | None = None,
    ) -> None:
        """发一条运行态事件；runId/root 用**锁内固化的值**，不再临时读 self。"""
        payload_extra = {"runId": run_id, **(extra or {})}
        seq = self.session.trace.next_seq()
        payload: dict[str, Any] = {
            "deviceId": self.session.device_id,
            "workflowRoot": workflow_root if workflow_root is not None else self._root,
            "seq": seq,
            "ts": round(time.time(), 3),
            "type": type_,
            "node": node or None,
            "edge": None,
            "message": message,
            "extra": payload_extra,
        }
        with contextlib.suppress(Exception):
            self.session.trace.add_event(
                TraceEvent(
                    seq=seq,
                    ts=time.time(),
                    type=type_,
                    node=node or None,
                    message=message,
                    extra=dict(payload_extra),
                )
            )
        with contextlib.suppress(Exception):
            # 宿主 stdout 背压/已关闭不能打死执行线程，也不能让 stop 卡在 emit 上。
            self.session.emit("engine.event", payload)


#: 滑动方向 → 单位向量（x 向右、y 向下，与归一化坐标一致）
_DIRECTION_VECTORS = {
    "up": (0.0, -1.0),
    "down": (0.0, 1.0),
    "left": (-1.0, 0.0),
    "right": (1.0, 0.0),
}


def _clamp(value: float) -> float:
    if not math.isfinite(value):
        return 0.0
    return max(0.0, min(1.0, value))


__all__ = [
    "DEFAULT_SWIPE_FROM",
    "GATE_BLOCKED_MESSAGE",
    "NEXT_ACTION_INSTRUCTIONS",
    "STATE_ERROR",
    "STATE_IDLE",
    "STATE_RUNNING",
    "STATE_STOPPED",
    "SWIPE_DISTANCE",
    "SWIPE_DURATION_MS",
    "JevRuntime",
]
