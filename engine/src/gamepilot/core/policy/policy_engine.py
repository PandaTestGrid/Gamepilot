"""独立策略树运行时（最小内核）。

只做"决策"，不碰设备，也不依赖 `state_machine.py` / `flow_engine.py`：
技能叶子通过注入的 `SkillExecutor` 执行，真实输入仍由现有执行器负责。

语义约定：
- 每次 `PolicyRunner.tick()` 是一拍；返回 `RUNNING` 的节点保留游标，下一拍从原处继续。
- 组合节点在返回终态的那一拍**不重置**子树，快照能保留结果；下一次 tick 前由 runner
  统一 `halt()` 复位（`_pending_reset`）。
- 并发运行中的节点用 `claim` 声明独占资源；同一拍内两个 `RUNNING` 节点抢同一个
  key 时抛 `ClaimConflictError`。这是最小资源仲裁接口，不是设备输入锁本身。
- 黑板上限、持久化、RPC 不在这里做；本模块只提供可测试的运行时内核。
"""

from __future__ import annotations

import random
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Protocol


class Status(Enum):
    """策略节点的一次执行结果。"""

    SUCCESS = "success"
    FAILURE = "failure"
    RUNNING = "running"


class PolicyError(ValueError):
    """策略树运行时/校验错误的基类。"""


class PolicyValidationError(PolicyError):
    """策略结构不合法（JSON 校验、构造参数越界等）。"""


class ClaimConflictError(PolicyError):
    """同一拍里两个运行中的节点声明了同一个资源。"""

    def __init__(self, key: str, owner: str, holder: str) -> None:
        super().__init__(f"资源「{key}」已被节点「{holder}」占用，节点「{owner}」不能重复声明")
        self.key = key
        self.owner = owner
        self.holder = holder


#: 黑板比较叶子的运算符（`policy_model` 的校验与运行时共用）
COMPARE_OPS: tuple[str, ...] = ("eq", "ne", "lt", "le", "gt", "ge", "contains", "exists")


class SkillExecutor(Protocol):
    """注入的技能执行器：`Skill` 叶子把 `action` 交给它，返回本次结果。"""

    def run(self, action: dict[str, Any], world: World) -> Status: ...


@dataclass
class World:
    """一拍的世界状态：黑板、注入的执行器、时钟与帧号。"""

    blackboard: dict[str, Any] = field(default_factory=dict)
    executor: SkillExecutor | None = None
    now: float = 0.0
    frame: int = 0

    def get(self, key: str, default: Any = None) -> Any:
        return self.blackboard.get(key, default)

    def set(self, key: str, value: Any) -> None:
        self.blackboard[key] = value


class Node:
    """策略节点基类：保持状态、tick 计数与快照。"""

    type_name = "node"

    def __init__(self, node_id: str, *, claim: Iterable[str] = ()) -> None:
        if not node_id:
            raise PolicyValidationError("节点 id 不能为空")
        self.id = node_id
        self.claim = tuple(claim)
        self.children: list[Node] = []
        self.status: Status | None = None
        self.ticks = 0
        #: 最近一次 tick 的耗时（毫秒，含子树）与累计耗时；只给运行态展示，不参与判定
        self.last_ms = 0.0
        self.total_ms = 0.0
        #: 最近一次 tick 抛出的异常文本；成功 tick 时清空。用于界面显示"失败原因"
        self.error: str | None = None

    def tick(self, world: World) -> Status:
        self.ticks += 1
        started = time.perf_counter()
        try:
            status = self._tick(world)
        except Exception as error:
            self.error = str(error) or error.__class__.__name__
            self.status = None
            raise
        else:
            self.error = None
            self.status = status
            return status
        finally:
            elapsed = (time.perf_counter() - started) * 1000.0
            self.last_ms = elapsed
            self.total_ms += elapsed

    def _tick(self, world: World) -> Status:
        raise NotImplementedError

    def halt(self) -> None:
        """中止并复位本节点与子树（游标、计时器、结果一起清掉）。"""
        self._reset()
        for child in self.children:
            child.halt()
        self.status = None
        self.last_ms = 0.0
        self.error = None

    def _reset(self) -> None:
        """子类清自己的内部状态（索引、计时器）；基类无状态。"""

    def snapshot(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type_name,
            "status": self.status.value if self.status is not None else "idle",
            "ticks": self.ticks,
            "ms": round(self.last_ms, 1),
            "totalMs": round(self.total_ms, 1),
            "error": self.error,
            "children": [child.snapshot() for child in self.children],
        }


class Composite(Node):
    """持有多个子节点的组合节点基类。"""

    def __init__(self, node_id: str, children: Iterable[Node], *, claim: Iterable[str] = ()) -> None:
        super().__init__(node_id, claim=claim)
        self.children = list(children)


class Decorator(Node):
    """只有一个子节点的装饰器基类。"""

    def __init__(self, node_id: str, child: Node, *, claim: Iterable[str] = ()) -> None:
        super().__init__(node_id, claim=claim)
        self.children = [child]

    @property
    def child(self) -> Node:
        return self.children[0]


class Root(Node):
    """策略文档根：透明入口节点，恰好 1 个子节点，行为完全委托给子节点。

    与其它节点不同，`root` 只是树的身份/入口（对齐 Unreal 的 Root），本身不产生行为；
    顶层逻辑放它的子节点（选择器 / 顺序等）。根节点只能出现在文档顶层。
    """

    type_name = "root"

    def __init__(self, node_id: str, child: Node, *, claim: Iterable[str] = ()) -> None:
        super().__init__(node_id, claim=claim)
        self.children = [child]

    @property
    def child(self) -> Node:
        return self.children[0]

    def _tick(self, world: World) -> Status:
        return self.child.tick(world)


class Sequence(Composite):
    """顺序执行：任一失败即失败；`memory=False` 时每拍从第一个子节点重评估。"""

    type_name = "sequence"

    def __init__(
        self,
        node_id: str,
        children: Iterable[Node],
        *,
        memory: bool = True,
        claim: Iterable[str] = (),
    ) -> None:
        super().__init__(node_id, children, claim=claim)
        self.memory = memory
        self._index = 0

    def _tick(self, world: World) -> Status:
        index = self._index if self.memory else 0
        while index < len(self.children):
            status = self.children[index].tick(world)
            if status is Status.RUNNING:
                self._index = index if self.memory else 0
                self._halt_after(index)
                return status
            if status is Status.FAILURE:
                self._index = 0
                self._halt_after(index)
                return status
            index += 1
        self._index = 0
        return Status.SUCCESS

    def _halt_after(self, index: int) -> None:
        """当前子节点之后的不该继续跑（非记忆序列重评估时要收回）。"""
        for child in self.children[index + 1 :]:
            child.halt()

    def _reset(self) -> None:
        self._index = 0


class ReactiveSelector(Composite):
    """每拍从第一个子节点重评估的选择器：高优先级分支可抢占低优先级分支。"""

    type_name = "selector"

    def _tick(self, world: World) -> Status:
        if not self.children:
            return Status.FAILURE
        for index, child in enumerate(self.children):
            status = child.tick(world)
            if status is Status.FAILURE:
                continue
            self._halt_others(index)
            return status
        return Status.FAILURE

    def _halt_others(self, active: int) -> None:
        for index, child in enumerate(self.children):
            if index != active:
                child.halt()


class RandomSelector(Composite):
    """随机选择：每拍打乱子节点顺序，按该顺序执行选择器语义（第一个非失败的分支胜出）。"""

    type_name = "random_selector"

    def __init__(
        self,
        node_id: str,
        children: Iterable[Node],
        *,
        rng: random.Random | None = None,
        claim: Iterable[str] = (),
    ) -> None:
        super().__init__(node_id, children, claim=claim)
        self._rng = rng if rng is not None else random.Random()

    def _tick(self, world: World) -> Status:
        if not self.children:
            return Status.FAILURE
        order = list(range(len(self.children)))
        self._rng.shuffle(order)
        for index in order:
            status = self.children[index].tick(world)
            if status is Status.FAILURE:
                continue
            self._halt_others(index)
            return status
        return Status.FAILURE

    def _halt_others(self, active: int) -> None:
        for index, child in enumerate(self.children):
            if index != active:
                child.halt()


class Parallel(Composite):
    """并行执行：`all` 需全部成功，`any` 首个成功即成功；失败/胜出时收回其它分支。"""

    type_name = "parallel"

    def __init__(
        self,
        node_id: str,
        children: Iterable[Node],
        *,
        mode: str = "all",
        claim: Iterable[str] = (),
    ) -> None:
        if mode not in ("all", "any"):
            raise PolicyValidationError(f"并行策略 mode 必须是 all/any，收到 {mode!r}")
        super().__init__(node_id, children, claim=claim)
        self.mode = mode

    def _tick(self, world: World) -> Status:
        if not self.children:
            return Status.SUCCESS if self.mode == "all" else Status.FAILURE
        outcomes: list[Status] = []
        for child in self.children:
            if child.status is Status.SUCCESS or child.status is Status.FAILURE:
                assert child.status is not None
                outcomes.append(child.status)
            else:
                outcomes.append(child.tick(world))
        if self.mode == "all":
            if Status.FAILURE in outcomes:
                self._halt_running()
                return Status.FAILURE
            if all(item is Status.SUCCESS for item in outcomes):
                return Status.SUCCESS
            return Status.RUNNING
        if Status.SUCCESS in outcomes:
            self._halt_running()
            return Status.SUCCESS
        if all(item is Status.FAILURE for item in outcomes):
            return Status.FAILURE
        return Status.RUNNING

    def _halt_running(self) -> None:
        for child in self.children:
            if child.status is Status.RUNNING:
                child.halt()


class Guard(Composite):
    """守卫：children[0] 是条件，条件成立后顺序执行其余子节点（记忆序列语义）。"""

    type_name = "guard"

    def __init__(self, node_id: str, children: Iterable[Node], *, claim: Iterable[str] = ()) -> None:
        items = list(children)
        if len(items) < 2:
            raise PolicyValidationError("守卫至少需要 2 个子节点（条件 + 执行体）")
        super().__init__(node_id, items, claim=claim)
        self._armed = False
        self._index = 1

    def _tick(self, world: World) -> Status:
        if not self._armed:
            condition = self.children[0].tick(world)
            if condition is Status.RUNNING:
                return Status.RUNNING
            if condition is Status.FAILURE:
                self._halt_body()
                return Status.FAILURE
            self._armed = True
            self._index = 1
        while self._index < len(self.children):
            status = self.children[self._index].tick(world)
            if status is Status.RUNNING:
                return Status.RUNNING
            if status is Status.FAILURE:
                self._finish()
                return Status.FAILURE
            self._index += 1
        self._finish()
        return Status.SUCCESS

    def _halt_body(self) -> None:
        for child in self.children[1:]:
            child.halt()

    def _finish(self) -> None:
        """本轮结束：复位指针并收掉条件与执行体，下一拍重新判条件。"""
        self._armed = False
        self._index = 1
        self._halt_body()
        self.children[0].halt()

    def _reset(self) -> None:
        self._armed = False
        self._index = 1


class Timeout(Decorator):
    """超时装饰器：从第一次 tick 起计时，超过 `seconds` 中止子树并返回失败。"""

    type_name = "timeout"

    def __init__(self, node_id: str, child: Node, seconds: float, *, claim: Iterable[str] = ()) -> None:
        if not seconds > 0:
            raise PolicyValidationError(f"超时秒数必须大于 0，收到 {seconds!r}")
        super().__init__(node_id, child, claim=claim)
        self.seconds = float(seconds)
        self._started_at: float | None = None

    def _tick(self, world: World) -> Status:
        if self._started_at is None:
            self._started_at = world.now
        if world.now - self._started_at > self.seconds:
            self.child.halt()
            self._started_at = None
            return Status.FAILURE
        status = self.child.tick(world)
        if status is not Status.RUNNING:
            self._started_at = None
        return status

    def _reset(self) -> None:
        self._started_at = None


class Retry(Decorator):
    """失败重试装饰器：`retries` 是首次尝试之后的额外次数，可配冷却。"""

    type_name = "retry"

    def __init__(
        self,
        node_id: str,
        child: Node,
        retries: int,
        *,
        cooldown: float = 0.0,
        claim: Iterable[str] = (),
    ) -> None:
        if retries < 0:
            raise PolicyValidationError(f"重试次数不能为负，收到 {retries!r}")
        if cooldown < 0:
            raise PolicyValidationError(f"重试冷却不能为负，收到 {cooldown!r}")
        super().__init__(node_id, child, claim=claim)
        self.retries = int(retries)
        self.cooldown = float(cooldown)
        self._failures = 0
        self._ready_at: float | None = None

    def _tick(self, world: World) -> Status:
        if self._ready_at is not None and world.now < self._ready_at:
            return Status.RUNNING
        status = self.child.tick(world)
        if status is Status.SUCCESS:
            self._failures = 0
            self._ready_at = None
            return status
        if status is Status.RUNNING:
            return status
        # 失败：收掉子树状态，还有次数就安排下一次尝试
        self._failures += 1
        self.child.halt()
        if self._failures > self.retries:
            self._failures = 0
            self._ready_at = None
            return Status.FAILURE
        self._ready_at = world.now + self.cooldown
        return Status.RUNNING

    def _reset(self) -> None:
        self._failures = 0
        self._ready_at = None


class Cooldown(Decorator):
    """冷却装饰器：子树结束后到下一轮之间必须等 `seconds`。"""

    type_name = "cooldown"

    def __init__(self, node_id: str, child: Node, seconds: float, *, claim: Iterable[str] = ()) -> None:
        if not seconds > 0:
            raise PolicyValidationError(f"冷却秒数必须大于 0，收到 {seconds!r}")
        super().__init__(node_id, child, claim=claim)
        self.seconds = float(seconds)
        self._ready_at: float | None = None
        self._completed = False

    def _tick(self, world: World) -> Status:
        if self._ready_at is not None and world.now < self._ready_at:
            return Status.RUNNING
        if self._completed:
            self.child.halt()
            self._completed = False
        status = self.child.tick(world)
        if status is not Status.RUNNING:
            self._completed = True
            self._ready_at = world.now + self.seconds
        return status

    def _reset(self) -> None:
        self._ready_at = None
        self._completed = False


class Inverter(Decorator):
    """取反：把子节点的成功/失败对调，RUNNING 原样透传。"""

    type_name = "inverter"

    def _tick(self, world: World) -> Status:
        status = self.child.tick(world)
        if status is Status.SUCCESS:
            return Status.FAILURE
        if status is Status.FAILURE:
            return Status.SUCCESS
        return status


class Until(Decorator):
    """直到成功：反复执行子节点，失败后下一拍重试；`max_iterations` 限次（0 = 不限）。"""

    type_name = "until"

    def __init__(self, node_id: str, child: Node, max_iterations: int = 0, *, claim: Iterable[str] = ()) -> None:
        if isinstance(max_iterations, bool) or not isinstance(max_iterations, int):
            raise PolicyValidationError(f"直到成功的最大次数必须是整数，收到 {max_iterations!r}")
        if not 0 <= max_iterations <= 10000:
            raise PolicyValidationError(f"直到成功的最大次数必须在 0..10000，收到 {max_iterations!r}")
        super().__init__(node_id, child, claim=claim)
        self.max_iterations = int(max_iterations)
        self._attempts = 0

    def _tick(self, world: World) -> Status:
        status = self.child.tick(world)
        if status is Status.SUCCESS:
            self._attempts = 0
            return Status.SUCCESS
        if status is Status.RUNNING:
            return status
        # 失败：收掉子节点状态，下一拍重新试；到次数上限才真正失败。
        self._attempts += 1
        self.child.halt()
        if self.max_iterations > 0 and self._attempts >= self.max_iterations:
            self._attempts = 0
            return Status.FAILURE
        return Status.RUNNING

    def _reset(self) -> None:
        self._attempts = 0


class Delay(Decorator):
    """延时：第一次进入先等 `seconds` 秒，到点后再 tick 子树；子树结束下次重新计时。"""

    type_name = "delay"

    def __init__(self, node_id: str, child: Node, seconds: float, *, claim: Iterable[str] = ()) -> None:
        if not seconds > 0:
            raise PolicyValidationError(f"延时秒数必须大于 0，收到 {seconds!r}")
        super().__init__(node_id, child, claim=claim)
        self.seconds = float(seconds)
        self._started_at: float | None = None

    def _tick(self, world: World) -> Status:
        if self._started_at is None:
            self._started_at = world.now
        if world.now - self._started_at < self.seconds:
            return Status.RUNNING
        status = self.child.tick(world)
        if status is not Status.RUNNING:
            self._started_at = None
        return status

    def _reset(self) -> None:
        self._started_at = None


class Skill(Node):
    """技能叶子：把 `action` 交给注入的执行器。"""

    type_name = "skill"

    def __init__(
        self,
        node_id: str,
        action: dict[str, Any],
        *,
        name: str = "",
        claim: Iterable[str] = (),
    ) -> None:
        super().__init__(node_id, claim=claim)
        self.action = dict(action)
        self.name = name
        #: 最近一次注入的执行器：halt 时用它取消**本节点**正在跑的动作（可选能力）
        self._executor: SkillExecutor | None = None

    def _tick(self, world: World) -> Status:
        if world.executor is None:
            raise PolicyError(f"技能「{self.name or self.id}」没有注入 SkillExecutor")
        self._executor = world.executor
        # 支持节点粒度的执行器（会话运行时用它区分每个叶子的动作槽）；测试里的
        # FakeExecutor 只有 run(action, world)，保持原协议可用。
        run_node = getattr(world.executor, "run_node", None)
        status = run_node(self.action, world, self.id) if callable(run_node) else world.executor.run(self.action, world)
        if not isinstance(status, Status):
            raise PolicyError(f"技能「{self.name or self.id}」的执行器必须返回 Status，收到 {status!r}")
        return status

    def _reset(self) -> None:
        """halt/复位：取消本节点正在执行的动作（宿主执行器可选实现 `cancel(nodeId)`）。"""
        cancel = getattr(self._executor, "cancel", None)
        if callable(cancel):
            cancel(self.id)


class Check(Node):
    """条件叶子（代码侧）：谓词为真返回成功，否则失败。"""

    type_name = "check"

    def __init__(self, node_id: str, predicate: Callable[[World], bool], *, claim: Iterable[str] = ()) -> None:
        super().__init__(node_id, claim=claim)
        self.predicate = predicate

    def _tick(self, world: World) -> Status:
        return Status.SUCCESS if self.predicate(world) else Status.FAILURE


@dataclass(frozen=True)
class CompareItem:
    """compare 多图求值里的一项：黑板键 + 比较方式 + 期望值。"""

    key: str
    op: str = "exists"
    value: Any = None

    def __post_init__(self) -> None:
        if not isinstance(self.key, str) or not self.key.strip():
            raise PolicyValidationError("compare item 的 key 必须是非空字符串")
        if self.op not in COMPARE_OPS:
            raise PolicyValidationError(f"比较方式必须是 {' / '.join(COMPARE_OPS)}，收到 {self.op!r}")


class Compare(Node):
    """条件叶子（JSON 侧）：比较黑板里的一个值（旧写法）或多张图（items + all/any）。"""

    type_name = "compare"

    def __init__(
        self,
        node_id: str,
        key: str | None = None,
        *,
        op: str = "eq",
        value: Any = None,
        items: Iterable[CompareItem] | None = None,
        mode: str = "all",
        claim: Iterable[str] = (),
    ) -> None:
        if op not in COMPARE_OPS:
            raise PolicyValidationError(f"比较方式必须是 {' / '.join(COMPARE_OPS)}，收到 {op!r}")
        if mode not in ("all", "any"):
            raise PolicyValidationError(f"compare items mode 必须是 all/any，收到 {mode!r}")
        if key is None and items is None:
            raise PolicyValidationError("compare 节点必须提供 key 或 items")
        super().__init__(node_id, claim=claim)
        self.key = key
        self.op = op
        self.value = value
        #: 多图列表；None 表示旧单键写法（此时用 key/op/value）
        self.items: tuple[CompareItem, ...] | None = None if items is None else tuple(items)
        self.mode = mode

    def _tick(self, world: World) -> Status:
        if self.items is not None:
            # 空 items 一律失败：all([]) 为真会让空条件误通过
            if not self.items:
                return Status.FAILURE
            outcomes = [self._evaluate(item.key, item.op, item.value, world) for item in self.items]
            ok = all(outcomes) if self.mode == "all" else any(outcomes)
            return Status.SUCCESS if ok else Status.FAILURE
        assert self.key is not None
        return Status.SUCCESS if self._evaluate(self.key, self.op, self.value, world) else Status.FAILURE

    @staticmethod
    def _evaluate(key: str, op: str, value: Any, world: World) -> bool:
        present = key in world.blackboard
        actual: Any = world.blackboard.get(key)
        if op == "exists":
            return present
        try:
            if op == "eq":
                return actual == value
            if op == "ne":
                return actual != value
            if op == "lt":
                return actual < value
            if op == "le":
                return actual <= value
            if op == "gt":
                return actual > value
            if op == "ge":
                return actual >= value
            return value in actual
        except TypeError:
            return False


class ClaimLedger:
    """最小资源声明账本：key → 占用它的节点 id。"""

    def __init__(self) -> None:
        self._owners: dict[str, str] = {}

    def acquire(self, owner: str, keys: Iterable[str]) -> None:
        for key in keys:
            holder = self._owners.get(key)
            if holder is not None and holder != owner:
                raise ClaimConflictError(key, owner, holder)
        for key in keys:
            self._owners[key] = owner

    def release(self, owner: str) -> None:
        for key in [key for key, holder in self._owners.items() if holder == owner]:
            del self._owners[key]

    def release_all(self) -> None:
        self._owners.clear()

    def owners(self) -> set[str]:
        return set(self._owners.values())

    def holders(self) -> dict[str, str]:
        return dict(self._owners)


def _walk_nodes(node: Node) -> Iterable[Node]:
    yield node
    for child in node.children:
        yield from _walk_nodes(child)


class PolicyRunner:
    """一拍一拍驱动策略树；每次 `tick()` 返回根节点这一拍的结果。"""

    def __init__(
        self,
        root: Node,
        *,
        executor: SkillExecutor | None = None,
        clock: Callable[[], float] | None = None,
        blackboard: dict[str, Any] | None = None,
    ) -> None:
        self.root = root
        self.executor = executor
        self.clock = clock if clock is not None else time.monotonic
        self.blackboard: dict[str, Any] = dict(blackboard or {})
        self.ledger = ClaimLedger()
        self.status: Status | None = None
        self.frame = 0
        self._pending_reset = False

    def tick(self) -> Status:
        """推进一拍。返回终态后，下一次 tick 会先复位整棵树再重新开始。"""
        if self._pending_reset:
            self.root.halt()
            self._pending_reset = False
        self.frame += 1
        world = World(
            blackboard=self.blackboard,
            executor=self.executor,
            now=float(self.clock()),
            frame=self.frame,
        )
        try:
            status = self.root.tick(world)
            self.status = status
            self._sync_claims()
        except Exception:
            # 冲突/异常不能留下"半个运行态"：复位子树并释放全部声明
            self.root.halt()
            self.ledger.release_all()
            self.status = None
            raise
        if status is not Status.RUNNING:
            self._pending_reset = True
        return status

    def halt(self) -> None:
        """外部中止：复位整棵树并释放资源声明。"""
        self.root.halt()
        self.ledger.release_all()
        self.status = None
        self._pending_reset = False

    def _sync_claims(self) -> None:
        running = {node.id: node for node in _walk_nodes(self.root) if node.status is Status.RUNNING}
        for owner in list(self.ledger.owners()):
            if owner not in running:
                self.ledger.release(owner)
        for node in _walk_nodes(self.root):
            if node.status is Status.RUNNING and node.claim:
                self.ledger.acquire(node.id, node.claim)

    def snapshot(self) -> dict[str, Any]:
        return {
            "status": self.status.value if self.status is not None else "idle",
            "frame": self.frame,
            "blackboard": dict(self.blackboard),
            "claims": self.ledger.holders(),
            "root": self.root.snapshot(),
        }
