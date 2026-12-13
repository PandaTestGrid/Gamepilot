"""策略树的动作执行与感知投影（会话运行时的执行侧）。

与 `core/policy_engine.py` 的分工：内核只做决策（tick 返回 running/success/failure），
**设备动作在这里的独立可取消 worker 线程里执行**。因此：

- `tick()` 只 poll 结果，绝不会被一次滑动/长按/延时阻塞；`timeout` / `selector`
  抢占能及时 `halt()`，被取消的动作通过 `cancel_event` 在下一个检查点退出。
- **串行输入闸门**：同一时刻最多一个动作 job。旧 job 没真正结束（含 UP 收尾）
  之前不会提交新输入，避免跨叶/跨 run 的迟到动作。
- 每拍把**只确认态**的命中投影成扁平黑板键：`detections.<label>` / `scores.<label>` /
  `coords.<label>`；每拍清掉不再命中的旧键（旧命中不残留）。
- `claim` 冲突在**发输入之前**检查（宿主注入 `claim_guard`）；`PolicyRunner` 在 tick
  之后记的账本只用于校验，不作为输入安全锁。

动作 schema（`policy.json` 的 `skill.params.action`）::

    {"type": "tap",    "target": "ok"}            # 或 {"x": 0.5, "y": 0.5}
    {"type": "click",  "x": 0.5, "y": 0.5}        # tap 的别名
    {"type": "double_click", "target": "ok"}       # 双击（流程图的点击 = click/double_click/long_press）
    {"type": "long_press",  "x": 0.5, "y": 0.5, "duration_ms": 600}
    {"type": "touch", "phase": "down", "x": 0.5, "y": 0.5}  # 触点：down / move / up
    {"type": "delay",  "duration_ms": 500}        # worker 里等，不阻塞 tick
    {"type": "key",    "name": "back"}
    {"type": "text",   "text": "hello"}
    {"type": "swipe",  "x": 0.1, "y": 0.5, "to": [0.1, 0.9], "duration_ms": 300}

`target` 走本拍投影的 `coords.<label>`；可选 `timeout_ms` 表示"等目标出现"的预算
（在 tick 里按拍判断，不占 worker）。
"""

from __future__ import annotations

import contextlib
import logging
import math
import threading
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import dataclass, field
from typing import Any

from .. import action_exec
from ..action_exec import ActionCancelledError, ActionDeferredError
from ..actions import Action
from ..ports import Controller
from .policy_engine import Status

logger = logging.getLogger("gamepilot.policy")

#: 策略动作允许的滑动/长按时长上限（毫秒）。动作在 worker 里执行，但仍是真实设备
#: 输入，太长会拖住串行闸门；超限直接报错而不是悄悄截断。
MAX_SWIPE_MS = 60_000
#: 延时上限（毫秒）：与步骤链的 `delay` 口径一致，避免手写错误把闸门占死。
MAX_DELAY_MS = 600_000
#: 手动输入占用输入通道时，worker 会一直等（可被 halt/stop 取消），不设隐式失败上限：
#: 按住屏幕/摇杆超过几秒就把 skill 判失败会打断正常玩法。
#: `close()` 等待动作线程收尾的上限（秒）。等待期间 tick 已经不推进。
WORKER_JOIN_S = 5.0

#: 策略动作类型（`tap` 与 `click` 等价；double_click / long_press / touch 与流程图的「动作」组对齐）
POLICY_ACTION_KINDS = (
    "tap",
    "click",
    "double_click",
    "long_press",
    "touch",
    "delay",
    "key",
    "text",
    "swipe",
    "nav_locate",
    "nav_move_to",
)

#: 投影键前缀：每拍重新写/清
PROJECTION_PREFIXES = ("detections.", "scores.", "coords.", "ambiguous.")


@dataclass(frozen=True)
class PolicyAction:
    """已校验的策略动作。坐标全部是 [0,1] 归一化值。"""

    kind: str
    target: str | None = None
    x: float = 0.0
    y: float = 0.0
    to: tuple[float, float] | None = None
    duration_ms: int = 0
    name: str = ""
    text: str = ""
    timeout_ms: int = 0
    #: 触点动作的相位：down / move / up（与流程图「触点」步骤一致）
    phase: str = ""
    #: Navigation keeps its explicit validated serialized configuration; never recognition target coords.
    nav_config: dict[str, Any] | None = None


def _number(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"策略动作的 {label} 必须是数字，收到 {value!r}")
    if not math.isfinite(float(value)):
        raise ValueError(f"策略动作的 {label} 必须是有限数字")
    return float(value)


def _coord(value: object, label: str) -> float:
    number = _number(value, label)
    if not 0.0 <= number <= 1.0:
        raise ValueError(f"策略动作的 {label} 必须在 0..1（归一化坐标），收到 {value!r}")
    return number


def _positive_int(value: object, label: str, maximum: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"策略动作的 {label} 必须是整数，收到 {value!r}")
    if not 1 <= value <= maximum:
        raise ValueError(f"策略动作的 {label} 必须在 1..{maximum}，收到 {value!r}")
    return int(value)


def _non_negative_int(value: object, label: str, maximum: int = 600_000) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"策略动作的 {label} 必须是整数，收到 {value!r}")
    if not 0 <= value <= maximum:
        raise ValueError(f"策略动作的 {label} 必须在 0..{maximum}，收到 {value!r}")
    return int(value)


def _to_point(value: object) -> tuple[float, float]:
    if isinstance(value, (list, tuple)) and len(value) == 2:
        return _coord(value[0], "to[0]"), _coord(value[1], "to[1]")
    raise ValueError(f"策略动作的 to 必须是 [x, y]，收到 {value!r}")


def parse_action(raw: object) -> PolicyAction:
    """校验 `skill.params.action`；非法值抛中文 `ValueError`（保存时/开跑前就能看见）。"""
    if not isinstance(raw, dict):
        raise ValueError(f"策略动作必须是对象，收到 {type(raw).__name__}")
    kind = str(raw.get("type") or "").strip().lower()
    if kind not in POLICY_ACTION_KINDS:
        raise ValueError(f"未支持策略动作类型: {kind or '(空)'}（可用: {' / '.join(POLICY_ACTION_KINDS)}）")
    if kind in ("nav_locate", "nav_move_to"):
        from ...nav.policy_tasks import parse_config

        config = parse_config(raw)
        return PolicyAction(kind=kind, timeout_ms=config["timeout_ms"], nav_config=config)
    if kind in ("tap", "click", "double_click", "long_press"):
        target = str(raw.get("target") or "").strip() or None
        x = raw.get("x")
        y = raw.get("y")
        timeout_ms = _non_negative_int(raw.get("timeout_ms", 0), "timeout_ms")
        duration_ms = 0
        if kind == "long_press":
            duration_ms = _positive_int(raw.get("duration_ms", 600), "duration_ms", 60_000)
        if target is not None:
            return PolicyAction(
                kind=kind, target=target, timeout_ms=timeout_ms, duration_ms=duration_ms
            )
        if x is None or y is None:
            raise ValueError("策略点击需要 target，或同时给 x 与 y")
        return PolicyAction(
            kind=kind, x=_coord(x, "x"), y=_coord(y, "y"), timeout_ms=timeout_ms, duration_ms=duration_ms
        )
    if kind == "touch":
        phase = str(raw.get("phase") or "").strip().lower()
        if phase not in ("down", "move", "up"):
            raise ValueError(f"策略触点的 phase 必须是 down / move / up，收到 {phase!r}")
        if "x" not in raw or "y" not in raw:
            raise ValueError("策略触点需要 x 与 y")
        return PolicyAction(kind=kind, phase=phase, x=_coord(raw.get("x"), "x"), y=_coord(raw.get("y"), "y"))
    if kind == "delay":
        # 规范字段是 duration_ms；仓库旧文档/旧 UI 用过 seconds，这里兼容（ms 优先）。
        if "duration_ms" in raw:
            return PolicyAction(
                kind=kind,
                duration_ms=_positive_int(raw.get("duration_ms"), "duration_ms", MAX_DELAY_MS),
            )
        if "seconds" in raw:
            seconds = _number(raw.get("seconds"), "seconds")
            if seconds < 0:
                raise ValueError(f"策略延时的 seconds 不能为负，收到 {seconds!r}")
            duration_ms = round(seconds * 1000)
            if duration_ms > MAX_DELAY_MS:
                raise ValueError(f"策略延时超过上限 {MAX_DELAY_MS}ms（seconds={seconds}）")
            return PolicyAction(kind=kind, duration_ms=duration_ms)
        raise ValueError("策略延时需要 duration_ms（旧写法 seconds 也接受）")
    if kind == "key":
        name = str(raw.get("name") or raw.get("value") or "").strip()
        if not name:
            raise ValueError("策略按键需要 name")
        return PolicyAction(kind=kind, name=name)
    if kind == "text":
        value = raw.get("text", raw.get("value"))
        if not isinstance(value, str):
            raise ValueError("策略输入文字需要 text（字符串）")
        return PolicyAction(kind=kind, text=value)
    # swipe
    x = _coord(raw.get("x"), "x")
    y = _coord(raw.get("y"), "y")
    if "to" in raw:
        to = _to_point(raw.get("to"))
    elif raw.get("to_x") is not None and raw.get("to_y") is not None:
        to = (_coord(raw.get("to_x"), "to_x"), _coord(raw.get("to_y"), "to_y"))
    else:
        raise ValueError("策略滑动需要 to: [x, y]")
    duration_ms = _positive_int(raw.get("duration_ms", 300), "duration_ms", MAX_SWIPE_MS)
    return PolicyAction(kind=kind, x=x, y=y, to=to, duration_ms=duration_ms)


def status_name(status: Status | None) -> str:
    """节点状态 → 前端契约值（idle / running / success / failure）。"""
    if status is Status.RUNNING:
        return "running"
    if status is Status.SUCCESS:
        return "success"
    if status is Status.FAILURE:
        return "failure"
    return "idle"


def node_status_map(root: Any) -> dict[str, str]:
    """把策略树拍平成 `{nodeId: idle|running|success|failure}`（嵌套树在前端不用适配）。"""
    out: dict[str, str] = {}
    stack = [root]
    while stack:
        node = stack.pop()
        out[str(node.id)] = status_name(node.status)
        stack.extend(node.children)
    return out


def node_info_map(root: Any) -> dict[str, dict[str, Any]]:
    """把策略树拍平成 `{nodeId: {status, ms, totalMs, error}}`（运行态展示用）。

    与 `node_status_map` 的区别：多带最近一次 tick 耗时、累计耗时与失败原因，
    前端据此显示每个节点的耗时/错误；判定语义仍然只看 status。
    """
    out: dict[str, dict[str, Any]] = {}
    stack = [root]
    while stack:
        node = stack.pop()
        out[str(node.id)] = {
            "status": status_name(node.status),
            "ms": round(float(getattr(node, "last_ms", 0.0)), 1),
            "totalMs": round(float(getattr(node, "total_ms", 0.0)), 1),
            "error": getattr(node, "error", None),
        }
        stack.extend(node.children)
    return out


def project_detections(
    blackboard: dict[str, Any],
    detections: dict[str, Any],
    projected: set[str],
) -> set[str]:
    """把这一拍的命中投影进黑板，返回本拍确认的标签集合。

    只认 `state == "confirmed"`（投票过滤后的结果）；`projected` 里上一拍有、这一拍
    不再确认的标签，对应键会被清掉（旧命中不残留）。
    """
    current: set[str] = set()
    for label, detection in detections.items():
        if getattr(detection, "state", "confirmed") != "confirmed":
            continue
        current.add(label)
        rect = detection.rect
        blackboard[f"detections.{label}"] = True
        blackboard[f"scores.{label}"] = round(float(detection.score), 4)
        if getattr(detection, "ambiguous", False):
            # 同分多候选：不投 coords（否则 target 点击会绕过 selection 的「不猜」默认）。
            blackboard.pop(f"coords.{label}", None)
            blackboard[f"ambiguous.{label}"] = True
        else:
            blackboard.pop(f"ambiguous.{label}", None)
            blackboard[f"coords.{label}"] = [round(float(rect.cx), 6), round(float(rect.cy), 6)]
    for label in projected - current:
        for prefix in PROJECTION_PREFIXES:
            blackboard.pop(f"{prefix}{label}", None)
    return current


def clear_projection(blackboard: dict[str, Any], projected: set[str]) -> None:
    for label in projected:
        for prefix in PROJECTION_PREFIXES:
            blackboard.pop(f"{prefix}{label}", None)


@dataclass
class _ActionJob:
    """一次性设备动作：tick 提交、worker 执行、tick 轮询结果。"""

    node_id: str
    action: PolicyAction
    point: tuple[float, float] | None
    cancel: threading.Event = field(default_factory=threading.Event)
    done: bool = False
    status: Status = Status.RUNNING
    error: str = ""


class PolicySkillExecutor:
    """策略 `skill` 叶子的执行器：串行闸门 + 可取消 worker。

    每个节点用 `node_id` 区分（`run_node`）；没有 node id 时退回
    `action` 对象身份，避免同 action 的两个叶子共用一个执行槽。
    """

    def __init__(
        self,
        controller: Controller,
        defaults: dict[str, Any],
        *,
        input_guard: Callable[[], AbstractContextManager[None]] | None = None,
        claim_guard: Callable[[str], str | None] | None = None,
        navigation_handler: Callable[[dict[str, Any], threading.Event], None] | None = None,
    ) -> None:
        self.controller = controller
        self.defaults = dict(defaults)
        self._input_guard = input_guard or contextlib.nullcontext
        #: 发输入前检查资源声明；返回非空字符串 = 冲突原因（不会发输入）
        self._claim_guard = claim_guard
        self._navigation_handler = navigation_handler
        self._cond = threading.Condition(threading.RLock())
        self._job: _ActionJob | None = None
        #: 等待目标出现的截止时刻（monotonic），按节点区分
        self._waiting: dict[str, float] = {}
        self._parsed: dict[str, tuple[dict[str, Any], PolicyAction]] = {}
        self._worker: threading.Thread | None = None
        self._closed = False
        #: 运行级"马上停"信号：关闭前先到，用来拦新动作/取消在跑动作
        self._stop_requested = False
        self.last_error = ""
        self._touch_point: tuple[float, float] | None = None
        self._touch_nodes: set[str] = set()
        self._touch_cleanup = False
        self._touch_failed = False

    # ------------------------------------------------------------------ #
    # tick 侧
    # ------------------------------------------------------------------ #

    def run(self, action: dict[str, Any], world: Any) -> Status:
        """`SkillExecutor` 协议入口（没有 node id 时按 action 对象身份区分）。"""
        return self.run_node(action, world, f"action:{id(action)}")

    def run_node(self, action: dict[str, Any], world: Any, node_id: str) -> Status:
        """推进一个 skill 叶子；返回 RUNNING 时动作仍在 worker 里，绝不阻塞。"""
        key = node_id or f"action:{id(action)}"
        with self._cond:
            if self._touch_failed:
                self.last_error = "策略触点释放未确认，拒绝继续输入"
                return Status.FAILURE
            if self._touch_cleanup:
                return Status.RUNNING
            if self._closed or self._stop_requested:
                self.last_error = "策略运行已停止"
                return Status.FAILURE
            job = self._job
            if job is not None and job.node_id == key:
                if not job.done:
                    return Status.RUNNING
                return self._take_result(job)
            if job is not None:
                # 串行输入闸门：上一个动作（含已取消的那次 UP 收尾）没结束就不发新输入。
                if not job.done:
                    return Status.RUNNING
                # 上一个动作属于别的节点且已结束：结果对它已无意义（它会被 halt/重入）。
                self._job = None
                self._cond.notify_all()
            try:
                parsed = self._parse_cached(action, key)
            except ValueError as error:
                self._waiting.pop(key, None)
                self.last_error = str(error)
                return Status.FAILURE
            point = self._resolve_point(parsed, world)
            if point is None:
                # 等待目标：**不能**在这里清 `_waiting`，否则每拍重置、超时永不触发。
                return self._wait_for_target(key, parsed, world)
            self._waiting.pop(key, None)
            if self._claim_guard is not None:
                conflict = self._claim_guard(key)
                if conflict:
                    self.last_error = conflict
                    return Status.FAILURE
            self._job = _ActionJob(key, parsed, point)
            self._ensure_worker()
            self._cond.notify_all()
            return Status.RUNNING

    def cancel(self, node_id: str) -> None:
        """halt 通知：取消该节点**正在跑**的动作与等待；worker 负责把 UP 收干净。"""
        with self._cond:
            self._waiting.pop(node_id, None)
            if node_id in self._touch_nodes:
                self._touch_cleanup = True
            job = self._job
            if job is not None and not job.done and job.node_id == node_id:
                job.cancel.set()
                self._touch_cleanup = self._touch_point is not None
                self._cond.notify_all()
            self._cond.notify_all()

    def request_stop(self) -> None:
        """运行级停止信号（不持运行锁、不停 worker）：立刻拦新输入并取消在跑动作。

        与 `close()` 的区别：这里只"喊停"，不 join。`close()` 才负责等动作线程收尾。
        """
        with self._cond:
            self._stop_requested = True
            self._touch_cleanup = self._touch_point is not None
            job = self._job
            if job is not None and not job.done:
                job.cancel.set()
            self._cond.notify_all()

    def close(self) -> bool:
        """取消并等 worker 退出；返回 False = 超时未收尾（设备输入可能未释放）。"""
        with self._cond:
            self._closed = True
            self._touch_cleanup = self._touch_point is not None
            self._waiting.clear()
            job = self._job
            if job is not None and not job.done:
                job.cancel.set()
            self._cond.notify_all()
            worker = self._worker
        if worker is None or worker is threading.current_thread():
            return True
        worker.join(timeout=WORKER_JOIN_S)
        if worker.is_alive():
            logger.error("策略动作线程在 %.1fs 内没有结束（设备输入可能未释放）", WORKER_JOIN_S)
            return False
        return self._touch_point is None and not self._touch_failed

    # ------------------------------------------------------------------ #
    # 内部
    # ------------------------------------------------------------------ #

    def _take_result(self, job: _ActionJob) -> Status:
        self._job = None
        self.last_error = job.error
        self._cond.notify_all()
        return job.status

    def _parse_cached(self, action: dict[str, Any], key: str) -> PolicyAction:
        cached = self._parsed.get(key)
        if cached is not None and cached[0] is action:
            return cached[1]
        parsed = parse_action(action)
        self._parsed[key] = (action, parsed)
        return parsed

    def _resolve_point(self, action: PolicyAction, world: Any) -> tuple[float, float] | None:
        if action.target is None:
            return (action.x, action.y)
        coords = world.get(f"coords.{action.target}")
        if not isinstance(coords, (list, tuple)) or len(coords) != 2:
            return None
        try:
            return (float(coords[0]), float(coords[1]))
        except (TypeError, ValueError):
            return None

    def _wait_for_target(self, key: str, action: PolicyAction, world: Any) -> Status:
        ambiguous = bool(world.get(f"ambiguous.{action.target}"))
        hint = "（多个同分候选，不猜）" if ambiguous else ""
        if action.timeout_ms <= 0:
            self.last_error = f"目标「{action.target}」当前没有确认命中{hint}"
            return Status.FAILURE
        deadline = self._waiting.get(key)
        if deadline is None:
            self._waiting[key] = float(world.now) + action.timeout_ms / 1000.0
            self.last_error = f"等待目标「{action.target}」出现{hint}"
            return Status.RUNNING
        if float(world.now) < deadline:
            self.last_error = f"等待目标「{action.target}」出现{hint}"
            return Status.RUNNING
        self._waiting.pop(key, None)
        self.last_error = f"等待目标「{action.target}」超时（{action.timeout_ms}ms）{hint}"
        return Status.FAILURE

    def _ensure_worker(self) -> None:
        if self._worker is not None and self._worker.is_alive():
            return
        self._worker = threading.Thread(target=self._worker_loop, name="policy-skill", daemon=True)
        self._worker.start()

    def _release_touch(self) -> None:
        """Only the serial worker releases its held pointer; failed UP poisons the gate."""
        try:
            with self._input_guard():
                if self._touch_point is not None:
                    self.controller.touch("up", *self._touch_point)
                    self._touch_point = None
                    self._touch_nodes.clear()
        except Exception:
            self._touch_failed = True
            logger.exception("策略触点释放失败")
        finally:
            with self._cond:
                self._touch_cleanup = False
                self._cond.notify_all()

    def _worker_loop(self) -> None:
        while True:
            with self._cond:
                while (self._job is None or self._job.done) and not self._closed and not self._touch_cleanup:
                    self._cond.wait()
                cleanup = self._touch_cleanup
                job = self._job
                if not cleanup and self._closed and (job is None or job.done):
                    return
            if cleanup:
                self._release_touch()
                continue
            status, error = self._execute(job)
            # A cancelled/failed continuation must unwind a preceding successful DOWN.
            if (status is Status.FAILURE or job.cancel.is_set() or self._closed or self._stop_requested) and self._touch_point is not None:
                self._touch_cleanup = True
                self._release_touch()
            with self._cond:
                job.status = status
                job.error = error
                job.done = True
                self._cond.notify_all()

    def _execute(self, job: _ActionJob) -> tuple[Status, str]:
        if self._touch_point is not None and job.action.kind in ("nav_locate", "nav_move_to"):
            self._touch_cleanup = True
            self._release_touch()
            if self._touch_failed:
                return Status.FAILURE, "策略触点释放未确认，拒绝导航"
        # 延时不是设备输入：不能占着输入锁睡（否则手动输入/其它 run 会被整段挡住）。
        # Navigation owns exact-run realtime input; holding automatic_input here would
        # deadlock its per-operation guard and block manual takeover for the whole task.
        if job.action.kind in ("delay", "nav_locate", "nav_move_to"):
            return self._run_guarded(job, use_guard=False)
        return self._run_guarded(job, use_guard=True)

    def _run_guarded(self, job: _ActionJob, *, use_guard: bool) -> tuple[Status, str]:
        try:
            while True:
                if job.cancel.is_set():
                    return Status.FAILURE, "动作已取消"
                try:
                    if not use_guard:
                        return self._perform(job)
                    with self._input_guard():
                        # 等输入锁期间可能已被 halt/stop：拿到锁后立刻复核，不能再发输入。
                        if job.cancel.is_set():
                            return Status.FAILURE, "动作已取消"
                        return self._perform(job)
                except ActionDeferredError:
                    # 手动输入优先：一直让路，直到松手或被取消（没有"等 5 秒判失败"）。
                    if job.cancel.wait(0.05):
                        return Status.FAILURE, "动作已取消"
        except ActionCancelledError:
            return Status.FAILURE, "动作已取消"
        except Exception as error:  # 设备/参数错误：这一步失败，不打死运行
            logger.exception("策略动作执行失败: %s", error)
            return Status.FAILURE, str(error) or error.__class__.__name__

    def _perform(self, job: _ActionJob) -> tuple[Status, str]:
        action = job.action
        if action.kind in ("nav_locate", "nav_move_to"):
            if self._navigation_handler is None or action.nav_config is None:
                raise ValueError("策略导航处理器未配置，拒绝执行导航动作")
            self._navigation_handler(action.nav_config, job.cancel)
            # A handler returning after halt must never publish success.
            if job.cancel.is_set():
                return Status.FAILURE, "动作已取消"
            return Status.SUCCESS, ""
        if action.kind == "delay":
            if job.cancel.wait(action.duration_ms / 1000.0):
                return Status.FAILURE, "动作已取消"
            return Status.SUCCESS, ""
        if action.kind in ("tap", "click", "double_click", "long_press"):
            point = job.point or (action.x, action.y)
            spec_type = "click" if action.kind in ("tap", "click") else action.kind
            spec: dict[str, Any] = {"type": spec_type, "x": point[0], "y": point[1]}
            if action.kind == "long_press":
                spec["duration_ms"] = action.duration_ms
            parsed = Action.parse(spec)
            action_exec.perform_taps(
                self.controller,
                [point],
                parsed,
                spec,
                self.defaults,
                cancel_event=job.cancel,
            )
            return Status.SUCCESS, ""
        if action.kind == "swipe":
            to = action.to or (action.x, action.y)
            spec = {
                "type": "swipe",
                "x": action.x,
                "y": action.y,
                "to_x": to[0],
                "to_y": to[1],
                "duration_ms": action.duration_ms,
            }
            parsed = Action.parse(spec)
            action_exec.perform_swipe(
                self.controller,
                (action.x, action.y),
                to,
                parsed,
                spec,
                self.defaults,
                cancel_event=job.cancel,
            )
            return Status.SUCCESS, ""
        if action.kind == "touch":
            if job.cancel.is_set():
                return Status.FAILURE, "动作已取消"
            touch = getattr(self.controller, "touch", None)
            if not callable(touch):
                raise ValueError("这个设备不支持「触点」")
            if action.phase == "down" and self._touch_point is not None:
                raise ValueError("策略触点已按下，拒绝重复 down")
            if action.phase != "up":
                # Record before I/O: a failing transport may already have delivered DOWN.
                self._touch_point = (action.x, action.y)
                self._touch_nodes.add(job.node_id)
            try:
                touch(action.phase, action.x, action.y)
            except Exception:
                if action.phase == "up":
                    self._touch_failed = True
                raise
            if action.phase == "up":
                self._touch_point = None
                self._touch_nodes.clear()
            return Status.SUCCESS, ""
        if action.kind == "key":
            if job.cancel.is_set():
                return Status.FAILURE, "动作已取消"
            action_exec.press(self.controller, action.name)
            return Status.SUCCESS, ""
        if action.kind == "text":
            if job.cancel.is_set():
                return Status.FAILURE, "动作已取消"
            text = getattr(self.controller, "text", None)
            if not callable(text):
                raise ValueError("这个设备不支持「输入文字」")
            text(action.text)
            return Status.SUCCESS, ""
        raise ValueError(f"未支持策略动作类型: {action.kind}")


__all__ = [
    "MAX_DELAY_MS",
    "MAX_SWIPE_MS",
    "POLICY_ACTION_KINDS",
    "PROJECTION_PREFIXES",
    "PolicyAction",
    "PolicySkillExecutor",
    "clear_projection",
    "node_info_map",
    "node_status_map",
    "parse_action",
    "project_detections",
    "status_name",
]
