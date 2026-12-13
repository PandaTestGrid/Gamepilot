"""策略树会话运行：把 `PolicyRunner` 接进设备的唯一执行帧循环。

职责边界（会话侧生命周期/事件/状态；决策仍是 `core/policy_engine.py`，动作执行在
`core/policy_execution.py` 的串行可取消 worker 里）：

- 一份设备同一时刻**只有一份策略在跑**；与步骤链/状态机 run 双向互斥。
- 定期推进一拍：识别 → 投影（只认 confirmed 命中）→ `runner.tick()`。Root 是树的入口，本身不产生行为，
  只负责把这一拍透传给顶层逻辑。节奏二选一（工作流 defaults）：
  `tick_every_frames`（>1 = 每 N 个采集帧一拍，最省资源）优先；否则按 `tick_ms`（默认 200ms；0 = 每帧）。
  根节点返回终态后**下一拍自动复位继续**，直到显式 stop。
- 运行态事件走现有 `engine.event` 通道：
  `policy_started` / `policy_node_status`（node = 策略节点 id）/ `policy_stopped`，
  `extra.runId` 带齐（停止原因/错误也在这里）。事件序号用 `TraceBuffer.next_seq()`
  的**会话级序列**，跨 run 不重置、不重号。
- 停止安全：run/root 匹配时先 signal（不持锁），再拿锁 halt 整树并 `close()` 动作线程
  （取消 + UP 收尾）。`request_stop` 会同时通知执行器，慢 perceive 期间也不会再发输入。
- 收尾失败（动作线程 join 超时）→ `error` 可见 + **禁止再次启动**（闸门未确认）。
- `status()` 读锁外快照，不被慢识别/执行阻塞；手动输入（按住屏幕/摇杆）期间暂停
  tick 并冻结策略时钟，松手后续跑，不把超时/重试的预算算在手动输入头上。
"""

from __future__ import annotations

import contextlib
import copy
import logging
import math
import threading
import time
import uuid
from typing import Any, NamedTuple

from ..core.flow.flow_blocks import as_int as _as_int
from ..core.frame import Frame
from ..core.graph import Graph
from ..core.policy.policy_engine import PolicyError, PolicyRunner, Status
from ..core.policy.policy_execution import PolicySkillExecutor, node_info_map, parse_action, project_detections
from ..core.recognizer import VoteFilter, perceive
from ..core.trace import TraceEvent
from ..policy.store import load_policy
from ..project import Project
from .models import _load_graph

logger = logging.getLogger("gamepilot.policy")

#: 会话状态值（前端契约：idle / running / stopped / error）
STATE_IDLE = "idle"
STATE_RUNNING = "running"
STATE_STOPPED = "stopped"
STATE_ERROR = "error"
#: 收尾没确认时禁止重启的原因（status.error 里原样给出）
GATE_BLOCKED_MESSAGE = "上一次停止未确认：策略动作线程没有退出（设备输入可能未释放），请重连设备后再运行策略"

#: `_teardown_locked` 的返回值：等锁外再发，避免 stdout 背压拖死 stop/tick。
#: 字段顺序：(type, node, message, extra, runId, workflowRoot) —— 身份在锁内固化，
#: 锁外 emit 时不会再被并发的 start 改写成新 run 的 id/root。
_EventSpec = tuple[str, str, str, dict[str, Any], str | None, str]

#: 工作流 defaults.tick_ms 缺省值：Root 每这个间隔触发一拍（0 = 每个采集帧都触发）
DEFAULT_TICK_MS = 200.0
MAX_TICK_MS = 10_000.0


def _tick_every_frames(graph: Any) -> int:
    """每 N 个采集帧触发一次 Tick（N=1 表示不用帧计数，退回 tick_ms 定时）。"""
    raw = graph.default("tick_every_frames", 1)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return 1
    frames = int(raw)
    return max(1, min(frames, 600))


def _tick_interval_seconds(graph: Any) -> float:
    raw = graph.default("tick_ms", DEFAULT_TICK_MS)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raw = DEFAULT_TICK_MS
    ms = float(raw)
    if not math.isfinite(ms) or ms <= 0:
        return 0.0
    return min(ms, MAX_TICK_MS) / 1000.0


class _RunSignal(NamedTuple):
    run_id: str
    root: str
    cancel: threading.Event
    executor: PolicySkillExecutor
    generation: object


class PolicyRuntime:
    """一台设备上的策略运行器（DeviceSession 持有，RPC/帧循环调用）。"""

    def __init__(self, session: Any) -> None:
        self.session = session
        self._lock = threading.RLock()
        self._runner: PolicyRunner | None = None
        self._executor: PolicySkillExecutor | None = None
        self._graph: Graph | None = None
        self._claims: dict[str, tuple[str, ...]] = {}
        self._root = ""
        self._run_id: str | None = None
        self._error: str | None = None
        self._state = STATE_IDLE
        #: 最近一拍拍平的节点运行信息（前端 nodes 契约：{status, ms, totalMs, error}）
        self._nodes: dict[str, dict[str, Any]] = {}
        self._projected: set[str] = set()
        self._vote: VoteFilter | None = None
        self._last_index = -1
        #: Root 定期触发 Tick 的间隔（秒）；0 = 每个采集帧都触发
        self._tick_interval_s = 0.0
        #: 上一拍时间；测试可把它置成 0（每帧都拍）
        self._tick_interval_override: float | None = None
        self._last_tick_at: float | None = None
        #: >1 = 每 N 个采集帧一拍（优先于 tick_ms）；1 = 按 tick_ms 定时
        self._tick_every_frames = 1
        self._last_tick_frame: int | None = None
        self._cancel = threading.Event()
        self._generation: object | None = None
        self._run_signal: _RunSignal | None = None
        #: 停止收尾失败（worker 没退出）后禁止再启动：闸门没确认，不能再发输入
        self._gate_blocked: str | None = None
        #: 正在收尾（halt/取消/等动作线程退出）：active 仍为 True，别的自动 run 不能趁机启动
        self._draining = False
        #: 锁外可读的运行态快照（status 轮询不能等慢 perceive）
        self._snapshot: dict[str, Any] = self._snapshot_of()

    # ------------------------------------------------------------------ #
    # 查询
    # ------------------------------------------------------------------ #

    @property
    def active(self) -> bool:
        """策略是否占用这台设备（运行中 / 正在收尾 / 收尾未确认闸门）。

        收尾 join 超时后 `_gate_blocked` 有值、旧 worker 可能还活着：此时也必须拦住
        flow/agent 等其它自动 owner，不能只靠 `policy.start` 自己拒绝。
        """
        return self._state == STATE_RUNNING or self._draining or bool(self._gate_blocked)

    @property
    def running(self) -> bool:
        return self._state == STATE_RUNNING

    @property
    def workflow_root(self) -> str:
        return self._root

    def status(self, workflow_root: str | None = None) -> dict[str, Any]:
        """`{running, workflowRoot, runId, status, error, blackboard, nodes}`。

        **不持运行锁**：读的是上一拍/上一次状态提交的快照，所以慢 perceive 不会把
        800ms 轮询卡住。`workflowRoot` 返回**真正在跑的那份**（另一份在跑也照实返回，
        前端据此锁住整台设备的控制权）；空闲时返回查询的 root（没传就用当前工作流）。
        """
        requested = self.session._root_key(workflow_root or self.session.project.root)
        snapshot = self._snapshot
        return {
            "running": bool(snapshot["running"]),
            "workflowRoot": snapshot["workflowRoot"] or requested,
            "runId": snapshot["runId"],
            "status": snapshot["status"],
            "error": snapshot["error"],
            # 深拷贝：调用方改返回值不能污染运行中的黑板/节点表
            "blackboard": copy.deepcopy(snapshot["blackboard"]),
            "nodes": copy.deepcopy(snapshot["nodes"]),
        }

    def _snapshot_of(self) -> dict[str, Any]:
        """按当前字段拼一份运行态快照（只在持锁时调用）。"""
        runner = self._runner
        running = self._state == STATE_RUNNING or self._draining
        return {
            "running": running,
            "workflowRoot": self._root,
            "runId": self._run_id,
            "status": self._state,
            "error": self._error,
            "blackboard": copy.deepcopy(runner.blackboard) if runner is not None else {},
            "nodes": copy.deepcopy(self._nodes) if running else {},
        }

    def _publish_locked(self) -> None:
        """提交快照（锁外轮询读它）；字段是浅拷贝，dict 值各自复制。"""
        self._snapshot = self._snapshot_of()

    # ------------------------------------------------------------------ #
    # 生命周期
    # ------------------------------------------------------------------ #

    def start(self, workflow_root: str | None = None) -> dict[str, Any]:
        """加载该工作流保存的 `policy.json` 并开始连续运行；已有 run/策略时明确报错。"""
        root = self.session._root_key(workflow_root or self.session.project.root)
        with self.session._lifecycle_lock:
            if self.session._stop.is_set():
                raise RuntimeError("会话已关闭，不能开始策略")
            if self._gate_blocked:
                raise RuntimeError(self._gate_blocked)
            with self._lock:
                if self._state == STATE_RUNNING or self._draining:
                    raise RuntimeError("策略已在运行，请先停止")
            if not root:
                raise RuntimeError("还没有选择脚本（工作流）")
            if self.session._manual_touch:
                raise RuntimeError("手动输入占用中，不能开始策略（松手后再试）")
            if self.session.running or self.session._any_running():
                raise RuntimeError("已有工作流在运行，请先停止")
            document = load_policy(root)
            if document is None:
                raise RuntimeError("该工作流还没有策略：先在「策略」页签保存一份 policy.json")
            graph = self._load_graph_for(root)
            try:
                from ..core.policy.policy_model import build_policy

                tree = build_policy(document.get("root"))
            except PolicyError as error:
                raise RuntimeError(f"策略树不合法：{error}") from error
            claims = self._validate_claims(tree)
            self._validate_skills(tree)
            from ..nav.policy_tasks import PolicyNavigationTasks

            generation = object()
            run_cancel = threading.Event()
            # Lock-free: stop joins the worker while holding the runtime lock.
            # A late worker must never borrow the next run's input authority.
            def is_current() -> bool:
                return (
                    self._generation is generation
                    and self._cancel is run_cancel
                    and self._state == STATE_RUNNING
                    and self._executor is executor
                    and not run_cancel.is_set()
                )

            navigation = PolicyNavigationTasks(
                self.session, generation=generation, is_current=is_current
            )
            executor = PolicySkillExecutor(
                self.session.controller,
                dict(graph.defaults),
                input_guard=self.session._automatic_input,
                claim_guard=self._claim_guard,
                navigation_handler=navigation.execute,
            )
            runner = PolicyRunner(tree, executor=executor, clock=time.monotonic)
            tick_interval_s = (
                self._tick_interval_override
                if self._tick_interval_override is not None
                else _tick_interval_seconds(graph)
            )
            vote = max(1, _as_int(graph.default("vote", 2), 2))
            tick_every_frames = _tick_every_frames(graph)
            with self._lock:
                if self.session._stop.is_set():
                    raise RuntimeError("会话已关闭，不能开始策略")
                # 复核：加载 policy/graph 期间 tick 异常收尾或 close 超时可能已把闸门关上。
                if self._gate_blocked:
                    raise RuntimeError(self._gate_blocked)
                if self._state == STATE_RUNNING or self._draining:
                    raise RuntimeError("策略已在运行，请先停止")
                self._runner = runner
                self._executor = executor
                self._graph = graph
                self._claims = claims
                self._root = root
                self._run_id = uuid.uuid4().hex
                self._error = None
                self._state = STATE_RUNNING
                self._nodes = node_info_map(tree)
                self._projected = set()
                self._vote = VoteFilter(vote)
                self._last_index = -1
                self._tick_interval_s = tick_interval_s
                self._last_tick_at = None
                self._tick_every_frames = tick_every_frames
                self._last_tick_frame = None
                self._cancel = run_cancel
                self._generation = generation
                self._run_signal = _RunSignal(self._run_id, root, run_cancel, executor, generation)
                self._publish_locked()
                started = ("policy_started", "", "策略开始运行", {}, self._run_id, self._root)
            # 策略运行期间 `session.running` 也置位（手动单步等入口据此拒绝并发输入）。
            self.session.running = True
            self._emit_event(*started)
            return self.status(root)

    def request_stop(self, workflow_root: str | None = None, run_id: str | None = None) -> None:
        """只发取消信号（不持运行锁、不等 tick）：RPC 在拿生命周期锁之前调用。

        `workflow_root` / `run_id` 用于**防止误停**别的 root 或更晚的 run：不匹配时
        什么也不做（stale stop 不能取消新 run）。
        """
        requested = self.session._root_key(workflow_root) if workflow_root else ""
        signal = self._run_signal
        if signal is None:
            return
        if requested and requested != signal.root:
            return
        if run_id and run_id != signal.run_id:
            return
        # One immutable snapshot: a concurrent restart cannot redirect either signal.
        signal.cancel.set()
        signal.executor.request_stop()

    def stop(
        self,
        workflow_root: str | None = None,
        *,
        run_id: str | None = None,
        reason: str = "已停止",
    ) -> dict[str, Any]:
        """停止策略：先校验 root/runId（防误停），再 signal，再 halt + 收尾。"""
        requested = self.session._root_key(workflow_root) if workflow_root else ""
        # 取消信号必须早于任何锁等待：tick 里正在跑的动作会立刻在检查点退出。
        self.request_stop(workflow_root, run_id)
        event: _EventSpec | None = None
        with self.session._lifecycle_lock:
            with self._lock:
                if self._state != STATE_RUNNING:
                    return self.status(workflow_root)
                if requested and requested != self._root:
                    # 只停调用方指定的那份；不误停另一份正在跑的策略。
                    return self.status(workflow_root)
                if run_id and self._run_id and run_id != self._run_id:
                    # 迟到的 stop 不能取消更晚启动的 run。
                    return self.status(workflow_root)
                self._cancel.set()
                if self._executor is not None:
                    self._executor.request_stop()
                event = self._teardown_locked(STATE_STOPPED, reason)
            if event is not None:
                self._emit_event(*event)
        return self.status(workflow_root)

    def shutdown(self) -> None:
        """会话关闭：必取消（不抛异常、不在关闭通道后再等事件写入）。"""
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
        """每帧一拍；识别/投影/决策都在这里，设备动作在 worker 里。"""
        if self._state != STATE_RUNNING:
            return
        if self.session._manual_touch:
            # 手动输入接管：直接停策略（本版不做"暂停+冻结时钟"），避免迟到的动作/坐标。
            event: _EventSpec | None = None
            with self._lock:
                if self._state == STATE_RUNNING:
                    self._cancel.set()
                    if self._executor is not None:
                        self._executor.request_stop()
                    event = self._teardown_locked(STATE_STOPPED, "手动输入接管，策略已停止")
            if event is not None:
                self._emit_event(*event)
            return
        if self._last_index >= 0 and frame.index <= self._last_index:
            return
        # Root 定期触发 Tick：没到间隔的采集帧直接丢（下一拍用最新帧）
        if self._tick_every_frames > 1:
            # 帧计数模式：每 N 个采集帧一拍（最省资源，不受帧率波动影响）
            if (
                self._last_tick_frame is not None
                and frame.index - self._last_tick_frame < self._tick_every_frames
            ):
                return
            self._last_tick_frame = frame.index
        else:
            now = time.monotonic()
            if (
                self._tick_interval_s > 0
                and self._last_tick_at is not None
                and now - self._last_tick_at < self._tick_interval_s
            ):
                return
            self._last_tick_at = now
        self._last_index = frame.index
        runner = self._runner
        graph = self._graph
        vote = self._vote
        if runner is None or graph is None or vote is None or self._cancel.is_set():
            return
        # 感知不持运行锁：慢识别器不能把 stop / status 卡住。
        try:
            detections = perceive(graph.recognizers, frame, vote)
            projected = project_detections(runner.blackboard, detections, self._projected)
        except Exception as error:
            logger.exception("策略感知异常（%s）", self._root)
            message = str(error) or error.__class__.__name__
            event = self._fail_locked(runner, f"策略运行异常：{message}", message)
            if event is not None:
                self._emit_event(*event)
            return
        self._projected = projected
        nodes_events: list[_EventSpec] = []
        event: _EventSpec | None = None
        with self._lock:
            if self._state != STATE_RUNNING or self._runner is not runner:
                return
            if self._cancel.is_set():
                event = self._teardown_locked(STATE_STOPPED, "已停止")
            else:
                try:
                    runner.tick()
                except Exception as error:  # 决策异常：整次运行失败，不留半状态
                    logger.exception("策略运行异常（%s）", self._root)
                    message = str(error) or error.__class__.__name__
                    event = self._teardown_locked(STATE_ERROR, f"策略运行异常：{message}", error=message)
                else:
                    nodes_events = self._collect_node_changes_locked()
                    self._publish_locked()
        for spec in nodes_events:
            self._emit_event(*spec)
        if event is not None:
            self._emit_event(*event)

    # ------------------------------------------------------------------ #
    # 内部
    # ------------------------------------------------------------------ #

    def _fail_locked(self, runner: PolicyRunner, message: str, error: str) -> _EventSpec | None:
        with self._lock:
            if self._state != STATE_RUNNING or self._runner is not runner:
                return None
            return self._teardown_locked(STATE_ERROR, message, error=error)

    def _load_graph_for(self, root: str) -> Graph:
        if self.session._same_root(root, self.session.project.root):
            with self.session.lock:
                return self.session.graph
        try:
            return _load_graph(Project(root=root))
        except Exception as error:
            raise RuntimeError(f"工作流「{root}」读不了（workflow.json / graph.json）：{error}") from error

    @staticmethod
    def _walk(node: Any) -> list[Any]:
        out: list[Any] = []
        stack = [node]
        while stack:
            current = stack.pop()
            out.append(current)
            stack.extend(current.children)
        return out

    def _validate_claims(self, tree: Any) -> dict[str, tuple[str, ...]]:
        """启动前静态校验 claim：只允许 skill 叶子声明，且并行分支不能抢同一个 key。

        运行时的账本（`PolicyRunner._sync_claims`）在 tick 之后才结算，不能当输入安全锁；
        所以"可能同时 RUNNING 的节点重复 claim"必须在发任何输入之前就拒绝。
        """
        parent: dict[int, Any] = {}
        stack = [tree]
        while stack:
            node = stack.pop()
            for child in node.children:
                parent[id(child)] = node
            stack.extend(node.children)
        claims: dict[str, tuple[str, ...]] = {}
        claimers: list[Any] = []
        for node in self._walk(tree):
            keys = tuple(str(item) for item in node.claim)
            if not keys:
                continue
            if getattr(node, "type_name", "") != "skill":
                raise RuntimeError(
                    f"claim 只能声明在 skill 叶子上：节点「{node.id}」是 {getattr(node, 'type_name', '?')}"
                )
            claims[str(node.id)] = keys
            claimers.append(node)
        for index, left in enumerate(claimers):
            for right in claimers[index + 1 :]:
                shared = set(claims[str(left.id)]) & set(claims[str(right.id)])
                if not shared:
                    continue
                common = self._lca(left, right, parent)
                if common is not None and getattr(common, "type_name", "") == "parallel":
                    raise RuntimeError(
                        f"claim「{sorted(shared)[0]}」同时声明在并行分支的「{left.id}」与「{right.id}」，"
                        "串行输入闸门无法仲裁；请改成顺序执行或拆开资源"
                    )
        return claims

    @staticmethod
    def _lca(left: Any, right: Any, parent: dict[int, Any]) -> Any | None:
        ancestors: set[int] = set()
        current: Any | None = left
        while current is not None:
            ancestors.add(id(current))
            current = parent.get(id(current))
        current = right
        while current is not None:
            if id(current) in ancestors:
                return current
            current = parent.get(id(current))
        return None

    @staticmethod
    def _validate_skills(tree: Any) -> None:
        """启动前把每个 skill 的动作按运行时 schema 校验一遍（别等跑起来才每拍失败）。"""
        stack = [tree]
        while stack:
            node = stack.pop()
            if getattr(node, "type_name", "") == "skill":
                action = getattr(node, "action", None)
                if not isinstance(action, dict):
                    raise RuntimeError(f"节点「{node.id}」的 action 必须是对象")
                try:
                    parse_action(action)
                except ValueError as error:
                    raise RuntimeError(f"节点「{node.id}」的动作不合法：{error}") from error
            stack.extend(node.children)

    def _claim_guard(self, node_id: str) -> str | None:
        """发输入前检查资源声明：**按节点当前 status** 判断持有者。

        不用 `PolicyRunner` 的账本（tick 之后才刷新，会把上一拍已完成的节点当成持有者，
        Sequence[A(claim), B(claim)] 同拍切换时会误报冲突）。
        """
        runner = self._runner
        if runner is None:
            return "策略未运行"
        keys = self._claims.get(node_id, ())
        if not keys:
            return None
        for node in self._walk(runner.root):
            if str(node.id) == node_id or node.status is not Status.RUNNING:
                continue
            shared = set(keys) & set(self._claims.get(str(node.id), ()))
            if shared:
                return f"资源「{sorted(shared)[0]}」已被运行中的节点「{node.id}」占用，不能发输入"
        return None

    def _collect_node_changes_locked(self) -> list[_EventSpec]:
        runner = self._runner
        if runner is None:
            return []
        current = node_info_map(runner.root)
        events: list[_EventSpec] = []
        for node_id, info in current.items():
            before = self._nodes.get(node_id)
            if before is not None and before.get("status") == info["status"] and before.get("error") == info["error"]:
                continue
            events.append(("policy_node_status", node_id, "", dict(info), self._run_id, self._root))
        self._nodes = current
        return events

    def _teardown_locked(self, state: str, message: str, *, error: str | None = None) -> _EventSpec:
        """halt 整树 → 取消/收尾动作线程 → 清状态 → 返回待发事件（锁外再 emit）。"""
        # 身份在清字段之前固化：锁外 emit 时即使新 run 已 start，也不会贴错 runId/root。
        run_id = self._run_id
        workflow_root = self._root
        runner = self._runner
        executor = self._executor
        # 收尾期间 active 仍为 True：别的自动 run / agent 不能趁机抢设备。
        self._draining = True
        self._cancel.set()
        self._generation = None
        self._run_signal = None
        self._runner = None
        self._executor = None
        self._graph = None
        self._claims = {}
        self._nodes = {}
        self._projected = set()
        self._vote = None
        self._state = state
        if error is not None:
            self._error = error
        self.session.running = False
        if runner is not None:
            with contextlib.suppress(Exception):
                runner.halt()
        close_ok = True
        if executor is not None:
            try:
                close_ok = executor.close()
            except Exception:
                logger.exception("策略动作线程收尾异常")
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
        return ("policy_stopped", "", message, extra, run_id, workflow_root)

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


__all__ = ["GATE_BLOCKED_MESSAGE", "STATE_ERROR", "STATE_IDLE", "STATE_RUNNING", "STATE_STOPPED", "PolicyRuntime"]
