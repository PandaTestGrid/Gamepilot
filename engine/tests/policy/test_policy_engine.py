"""策略树运行时（`core/policy_engine.py` / `core/policy_model.py`）的单元测试。

运行时不接设备：技能全部由 FakeExecutor 返回脚本化结果，时钟用 FakeClock，
所以超时、冷却、重试都能靠手动推进时间验证。
"""

from __future__ import annotations

import random
from typing import Any

import pytest

from gamepilot.core.policy.policy_engine import (
    Check,
    ClaimConflictError,
    ClaimLedger,
    Compare,
    CompareItem,
    Cooldown,
    Delay,
    Guard,
    Inverter,
    Node,
    Parallel,
    PolicyError,
    PolicyRunner,
    PolicyValidationError,
    RandomSelector,
    ReactiveSelector,
    Retry,
    Sequence,
    Skill,
    Status,
    Timeout,
    Until,
    World,
)
from gamepilot.core.policy.policy_model import build_policy, validate_policy


class FakeClock:
    def __init__(self, now: float = 0.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


class FakeExecutor:
    """按 action.name 返回脚本结果；列表最后一项会重复（便于持续 RUNNING）。"""

    def __init__(self, script: dict[str, list[Status]] | None = None) -> None:
        self.script = {name: list(items) for name, items in (script or {}).items()}
        self.calls: list[tuple[str, int]] = []

    def run(self, action: dict[str, Any], world: World) -> Status:
        name = str(action.get("name") or "")
        self.calls.append((name, world.frame))
        queued = self.script.get(name)
        if not queued:
            return Status.SUCCESS
        if len(queued) > 1:
            return queued.pop(0)
        return queued[0]

    def names(self) -> list[str]:
        return [name for name, _ in self.calls]


def skill(node_id: str, *, claim: tuple[str, ...] = ()) -> Skill:
    return Skill(node_id, {"name": node_id}, name=node_id, claim=claim)


def runner(root: Node, executor: FakeExecutor, clock: FakeClock | None = None) -> PolicyRunner:
    return PolicyRunner(root, executor=executor, clock=clock if clock is not None else FakeClock())


# ---------------------------------------------------------------------------
# 序列 / 选择器
# ---------------------------------------------------------------------------


def test_sequence_runs_children_in_order() -> None:
    executor = FakeExecutor({"a": [Status.SUCCESS], "b": [Status.SUCCESS]})
    root = Sequence("root", [skill("a"), skill("b")])
    engine = runner(root, executor)

    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "b"]
    assert root.status is Status.SUCCESS
    assert engine.snapshot()["status"] == "success"


def test_sequence_failure_stops_later_children() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE], "b": [Status.SUCCESS]})
    root = Sequence("root", [skill("a"), skill("b")])
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert executor.names() == ["a"]


def test_sequence_restarts_from_first_child_after_failure() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE, Status.SUCCESS], "b": [Status.SUCCESS]})
    root = Sequence("root", [skill("a"), skill("b")])
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a", "b"]


def test_sequence_with_memory_keeps_the_running_child() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING, Status.RUNNING, Status.SUCCESS], "b": [Status.SUCCESS]})
    root = Sequence("root", [skill("a"), skill("b")])
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a", "a", "b"]


def test_reactive_sequence_rechecks_first_child_every_tick() -> None:
    executor = FakeExecutor({"work": [Status.SUCCESS]})
    root = Sequence(
        "root",
        [Check("go", lambda world: bool(world.blackboard.get("go"))), skill("work")],
        memory=False,
    )
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert executor.names() == []
    engine.blackboard["go"] = True
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["work"]


def test_reactive_selector_preempts_running_lower_priority_branch() -> None:
    executor = FakeExecutor({"b": [Status.RUNNING], "a": [Status.SUCCESS]})
    lower = skill("b")
    root = ReactiveSelector(
        "root",
        [
            Sequence("guarded", [Check("go", lambda world: bool(world.blackboard.get("go"))), skill("a")]),
            lower,
        ],
    )
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert executor.names() == ["b"]
    engine.blackboard["go"] = True
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["b", "a"]
    assert lower.status is None, "抢占后低优先级分支必须被收掉"


def test_reactive_selector_does_not_tick_later_children_while_first_runs() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING], "b": [Status.SUCCESS]})
    root = ReactiveSelector("root", [skill("a"), skill("b")])
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.RUNNING
    assert executor.names() == ["a", "a"]


# ---------------------------------------------------------------------------
# 并行
# ---------------------------------------------------------------------------


def test_parallel_all_waits_for_every_branch() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING, Status.SUCCESS], "b": [Status.SUCCESS]})
    a, b = skill("a"), skill("b")
    root = Parallel("root", [a, b])
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "b", "a"]
    assert a.status is Status.SUCCESS
    assert b.status is Status.SUCCESS


def test_parallel_all_failure_cancels_running_siblings() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE], "b": [Status.RUNNING]})
    a, b = skill("a"), skill("b")
    root = Parallel("root", [a, b])
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert a.status is Status.FAILURE
    assert b.status is None


def test_parallel_any_first_success_cancels_others() -> None:
    executor = FakeExecutor({"a": [Status.SUCCESS], "b": [Status.RUNNING]})
    a, b = skill("a"), skill("b")
    root = Parallel("root", [a, b], mode="any")
    engine = runner(root, executor)

    assert engine.tick() is Status.SUCCESS
    assert a.status is Status.SUCCESS
    assert b.status is None


def test_parallel_any_waits_until_a_branch_succeeds() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING, Status.SUCCESS], "b": [Status.FAILURE]})
    root = Parallel("root", [skill("a"), skill("b")], mode="any")
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS


def test_parallel_any_fails_only_when_all_branches_fail() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE], "b": [Status.FAILURE]})
    root = Parallel("root", [skill("a"), skill("b")], mode="any")
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE


# ---------------------------------------------------------------------------
# 装饰器
# ---------------------------------------------------------------------------


def test_timeout_fails_and_halts_child_after_budget() -> None:
    clock = FakeClock()
    executor = FakeExecutor({"a": [Status.RUNNING]})
    child = skill("a")
    root = Timeout("root", child, 5.0)
    engine = runner(root, executor, clock)

    assert engine.tick() is Status.RUNNING
    clock.advance(4.0)
    assert engine.tick() is Status.RUNNING
    clock.advance(2.0)
    assert engine.tick() is Status.FAILURE
    assert child.status is None
    assert executor.names() == ["a", "a"]


def test_timeout_child_finishing_within_budget_passes() -> None:
    clock = FakeClock()
    executor = FakeExecutor({"a": [Status.RUNNING, Status.SUCCESS]})
    engine = runner(Timeout("root", skill("a"), 5.0), executor, clock)

    assert engine.tick() is Status.RUNNING
    clock.advance(1.0)
    assert engine.tick() is Status.SUCCESS


def test_retry_retries_failed_child() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE, Status.FAILURE, Status.SUCCESS]})
    root = Retry("root", skill("a"), 2)
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a", "a"]


def test_retry_fails_after_exhausting_retries() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE]})
    root = Retry("root", skill("a"), 1)
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.FAILURE
    assert executor.names() == ["a", "a"]


def test_retry_cooldown_waits_before_next_attempt() -> None:
    clock = FakeClock()
    executor = FakeExecutor({"a": [Status.FAILURE, Status.SUCCESS]})
    root = Retry("root", skill("a"), 1, cooldown=3.0)
    engine = runner(root, executor, clock)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.RUNNING
    assert executor.names() == ["a"], "冷却期间不该再次执行"
    clock.advance(3.0)
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a"]


def test_cooldown_blocks_reentry_then_resumes() -> None:
    executor = FakeExecutor({"a": [Status.SUCCESS]})
    child = skill("a")
    node = Cooldown("cool", child, 2.0)
    # 直接在节点上推进：PolicyRunner 在根节点返回终态后会复位整棵树，
    # 而冷却装饰器的语义发生在"父节点仍 RUNNING、同一子树被反复 tick"时。
    world = World(executor=executor, now=0.0)
    assert node.tick(world) is Status.SUCCESS
    world.now = 0.5
    assert node.tick(world) is Status.RUNNING
    assert executor.names() == ["a"]
    world.now = 2.0
    assert node.tick(world) is Status.SUCCESS
    assert executor.names() == ["a", "a"]


# ---------------------------------------------------------------------------
# Claim / 快照 / 错误
# ---------------------------------------------------------------------------


def test_claim_ledger_acquires_releases_and_detects_conflict() -> None:
    ledger = ClaimLedger()
    ledger.acquire("a", ("input",))
    ledger.acquire("a", ("input",))  # 同一节点重复声明不算冲突
    with pytest.raises(ClaimConflictError, match="input"):
        ledger.acquire("b", ("input",))
    assert ledger.holders() == {"input": "a"}
    ledger.release("a")
    assert ledger.holders() == {}


def test_parallel_branches_claiming_same_resource_conflict() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING], "b": [Status.RUNNING]})
    a = skill("a", claim=("input",))
    b = skill("b", claim=("input",))
    root = Parallel("root", [a, b])
    engine = runner(root, executor)

    with pytest.raises(ClaimConflictError, match="input"):
        engine.tick()
    assert engine.status is None
    assert engine.ledger.holders() == {}
    assert a.status is None
    assert b.status is None


def test_claim_released_when_skill_finishes() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING, Status.SUCCESS]})
    node = skill("a", claim=("input",))
    engine = runner(Sequence("root", [node]), executor)

    assert engine.tick() is Status.RUNNING
    assert engine.ledger.holders() == {"input": "a"}
    assert engine.tick() is Status.SUCCESS
    assert engine.ledger.holders() == {}


def test_halt_resets_tree_and_releases_claims() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING]})
    node = skill("a", claim=("input",))
    engine = runner(Sequence("root", [node]), executor)

    assert engine.tick() is Status.RUNNING
    engine.halt()
    assert engine.status is None
    assert node.status is None
    assert engine.ledger.holders() == {}
    assert engine.snapshot()["root"]["status"] == "idle"
    assert engine.tick() is Status.RUNNING
    assert executor.names() == ["a", "a"]


def test_snapshot_contains_status_ticks_claims_and_blackboard() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING]})
    node = skill("a", claim=("input",))
    engine = runner(Sequence("root", [node]), executor)
    engine.blackboard["hp"] = 7

    assert engine.tick() is Status.RUNNING
    snapshot = engine.snapshot()
    assert snapshot["status"] == "running"
    assert snapshot["blackboard"]["hp"] == 7
    assert snapshot["claims"] == {"input": "a"}
    root_snapshot = snapshot["root"]
    assert root_snapshot["id"] == "root"
    assert root_snapshot["type"] == "sequence"
    assert root_snapshot["children"][0]["status"] == "running"
    assert root_snapshot["children"][0]["ticks"] == 1


def test_skill_without_executor_raises() -> None:
    engine = PolicyRunner(Skill("a", {"name": "a"}))
    with pytest.raises(PolicyError, match="SkillExecutor"):
        engine.tick()
    assert engine.status is None


def test_executor_must_return_status() -> None:
    class BadExecutor:
        def run(self, action: dict[str, Any], world: World) -> Status:
            return "success"  # type: ignore[return-value]

    engine = PolicyRunner(Skill("a", {"name": "a"}), executor=BadExecutor())
    with pytest.raises(PolicyError, match="必须返回 Status"):
        engine.tick()


def test_world_helpers_and_check_predicate() -> None:
    world = World()
    world.set("hp", 3)
    assert world.get("hp") == 3
    assert world.get("missing", 9) == 9

    engine = PolicyRunner(Check("hp-ok", lambda item: item.get("hp", 0) >= 3), blackboard={"hp": 5})
    assert engine.tick() is Status.SUCCESS
    engine.blackboard["hp"] = 1
    assert engine.tick() is Status.FAILURE


@pytest.mark.parametrize(
    ("op", "value", "blackboard", "expected"),
    [
        ("eq", 3, {"n": 3}, Status.SUCCESS),
        ("eq", 3, {"n": 4}, Status.FAILURE),
        ("ne", 3, {"n": 4}, Status.SUCCESS),
        ("lt", 3, {"n": 2}, Status.SUCCESS),
        ("le", 3, {"n": 3}, Status.SUCCESS),
        ("gt", 3, {"n": 2}, Status.FAILURE),
        ("ge", 3, {"n": 3}, Status.SUCCESS),
        ("contains", "abc", {"n": "xxabcxx"}, Status.SUCCESS),
        ("contains", 9, {"n": 9}, Status.FAILURE),
        ("exists", None, {"n": None}, Status.SUCCESS),
        ("exists", None, {}, Status.FAILURE),
    ],
)
def test_compare_ops(op: str, value: Any, blackboard: dict[str, Any], expected: Status) -> None:
    engine = PolicyRunner(Compare("cmp", "n", op=op, value=value), blackboard=blackboard)
    assert engine.tick() is expected


# ---------------------------------------------------------------------------
# compare 多图（items + all/any）
# ---------------------------------------------------------------------------


def evaluate(node: Compare, blackboard: dict[str, Any]) -> Status:
    return PolicyRunner(node, blackboard=blackboard).tick()


def test_compare_items_all_requires_every_item() -> None:
    node = Compare(
        "cmp",
        items=(CompareItem("detections.金币"), CompareItem("scores.血量", "le", 0.2)),
    )
    assert node.mode == "all"
    assert evaluate(node, {"detections.金币": True, "scores.血量": 0.1}) is Status.SUCCESS
    assert evaluate(node, {"detections.金币": True, "scores.血量": 0.9}) is Status.FAILURE
    assert evaluate(node, {"detections.金币": True}) is Status.FAILURE


def test_compare_items_any_succeeds_on_one_item() -> None:
    node = Compare(
        "cmp",
        items=(CompareItem("detections.金币"), CompareItem("scores.血量", "le", 0.2)),
        mode="any",
    )
    assert evaluate(node, {"scores.血量": 0.1}) is Status.SUCCESS
    assert evaluate(node, {"detections.金币": True}) is Status.SUCCESS
    assert evaluate(node, {}) is Status.FAILURE


def test_compare_items_empty_always_fails() -> None:
    for mode in ("all", "any"):
        node = Compare("cmp", items=(), mode=mode)
        assert evaluate(node, {"detections.金币": True}) is Status.FAILURE


def test_compare_items_default_op_is_exists() -> None:
    item = CompareItem("loot")
    assert item.op == "exists"
    assert item.value is None
    node = Compare("cmp", items=(item,))
    assert node.mode == "all"
    assert evaluate(node, {"loot": None}) is Status.SUCCESS
    assert evaluate(node, {}) is Status.FAILURE


def test_compare_items_type_mismatch_is_failure() -> None:
    node = Compare("cmp", items=(CompareItem("hp", "lt", 0.2),))
    assert evaluate(node, {"hp": "not-a-number"}) is Status.FAILURE


def test_compare_legacy_single_key_still_works() -> None:
    node = Compare("cmp", "hp", op="le", value=0.2)
    assert node.items is None
    assert evaluate(node, {"hp": 0.1}) is Status.SUCCESS
    assert evaluate(node, {"hp": 0.9}) is Status.FAILURE


def test_compare_requires_key_or_items() -> None:
    with pytest.raises(PolicyValidationError, match="key 或 items"):
        Compare("cmp")


def test_compare_rejects_invalid_mode() -> None:
    with pytest.raises(PolicyValidationError, match="mode 必须是 all/any"):
        Compare("cmp", "hp", mode="fast")


# ---------------------------------------------------------------------------
# JSON policy 构建 / 校验
# ---------------------------------------------------------------------------


def test_build_policy_builds_nested_tree_and_runs() -> None:
    payload: dict[str, Any] = {
        "type": "sequence",
        "id": "root",
        "claim": ["input.pointer"],
        "children": [
            {"type": "compare", "id": "ready", "params": {"key": "ready", "op": "eq", "value": True}},
            {
                "type": "skill",
                "id": "open",
                "params": {"name": "open", "action": {"type": "tap", "name": "open", "x": 0.5}},
            },
        ],
    }
    root = build_policy(payload)
    assert isinstance(root, Sequence)
    assert root.claim == ("input.pointer",)
    executor = FakeExecutor()
    engine = PolicyRunner(root, executor=executor, blackboard={"ready": True})

    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["open"]


def test_build_policy_parses_decorator_params() -> None:
    payload = {
        "type": "retry",
        "id": "retry",
        "params": {"retries": 2, "cooldown": 1.5},
        "children": [{"type": "skill", "id": "s", "params": {"action": {"type": "tap"}}}],
    }
    root = build_policy(payload)
    assert isinstance(root, Retry)
    assert root.retries == 2
    assert root.cooldown == 1.5

    default = build_policy(
        {
            "type": "sequence",
            "id": "root",
            "children": [{"type": "skill", "id": "s", "params": {"action": {"type": "tap"}}}],
        }
    )
    assert isinstance(default, Sequence)
    assert default.memory is True


def test_validate_policy_only_checks_structure() -> None:
    validate_policy({"type": "skill", "id": "s", "params": {"action": {"type": "tap"}}})
    with pytest.raises(PolicyValidationError, match="type 必须是"):
        validate_policy({"type": "bogus", "id": "x"})


def test_build_policy_parses_compare_items_and_runs() -> None:
    payload = {
        "type": "compare",
        "id": "loot",
        "params": {
            "items": [
                {"key": "detections.金币"},
                {"key": "scores.血量", "op": "le", "value": 0.2},
            ],
            "mode": "any",
        },
    }
    node = build_policy(payload)
    assert isinstance(node, Compare)
    assert node.key is None
    assert node.mode == "any"
    assert node.items == (CompareItem("detections.金币"), CompareItem("scores.血量", "le", 0.2))
    assert evaluate(node, {"detections.金币": True}) is Status.SUCCESS
    assert evaluate(node, {"scores.血量": 0.1}) is Status.SUCCESS
    assert evaluate(node, {"scores.血量": 0.9}) is Status.FAILURE


def test_build_policy_compare_items_default_mode_is_all() -> None:
    node = build_policy({"type": "compare", "id": "cmp", "params": {"items": [{"key": "a"}, {"key": "b"}]}})
    assert isinstance(node, Compare)
    assert node.mode == "all"
    assert evaluate(node, {"a": 1}) is Status.FAILURE
    assert evaluate(node, {"a": 1, "b": 2}) is Status.SUCCESS


def test_build_policy_legacy_compare_keeps_key_form() -> None:
    node = build_policy({"type": "compare", "id": "hp", "params": {"key": "hp", "op": "le", "value": 0.2}})
    assert isinstance(node, Compare)
    assert node.items is None
    assert node.key == "hp"
    assert node.op == "le"
    assert node.value == 0.2


@pytest.mark.parametrize(
    ("payload", "match"),
    [
        ([], "必须是对象"),
        ({"type": "teleport", "id": "x"}, "type 必须是"),
        ({"id": "x"}, "type 必须是"),
        ({"type": "sequence", "children": []}, "缺少非空字符串字段「id」"),
        (
            {"type": "sequence", "id": "x", "children": [{"type": "skill", "id": "x", "params": {"action": {"a": 1}}}]},
            "重复",
        ),
        ({"type": "sequence", "id": "x"}, "至少需要一个子节点"),
        ({"type": "selector", "id": "x", "children": []}, "至少需要一个子节点"),
        ({"type": "parallel", "id": "x", "children": []}, "至少需要一个子节点"),
        (
            {"type": "timeout", "id": "x", "params": {"seconds": 1}, "children": []},
            "必须恰好有一个子节点",
        ),
        (
            {"type": "skill", "id": "x", "children": [{"type": "skill", "id": "y", "params": {"action": {"a": 1}}}]},
            "是叶子节点",
        ),
        (
            {"type": "parallel", "id": "x", "params": {"mode": "fast"}, "children": []},
            "至少需要一个子节点",
        ),
        (
            {
                "type": "parallel",
                "id": "x",
                "params": {"mode": "fast"},
                "children": [{"type": "skill", "id": "s", "params": {"action": {"a": 1}}}],
            },
            "mode 必须是 all/any",
        ),
        (
            {
                "type": "timeout",
                "id": "x",
                "params": {"seconds": 0},
                "children": [{"type": "skill", "id": "s", "params": {"action": {"a": 1}}}],
            },
            "必须大于 0",
        ),
        (
            {
                "type": "retry",
                "id": "x",
                "params": {"retries": -1},
                "children": [{"type": "skill", "id": "s", "params": {"action": {"a": 1}}}],
            },
            "非负整数",
        ),
        (
            {
                "type": "sequence",
                "id": "x",
                "params": {"memory": "yes"},
                "children": [{"type": "skill", "id": "s", "params": {"action": {"a": 1}}}],
            },
            "必须是布尔值",
        ),
        ({"type": "skill", "id": "x", "params": {}}, "params.action"),
        ({"type": "compare", "id": "x", "params": {"op": "eq"}}, "字段「key」"),
        ({"type": "compare", "id": "x", "params": {"key": "n", "op": "bogus"}}, "params.op 必须是"),
        ({"type": "compare", "id": "x", "params": {"key": "n"}, "claim": "input"}, "claim 必须是字符串数组"),
        ({"type": "compare", "id": "x", "params": {"key": "n"}, "claim": ["  "]}, "非空字符串"),
        ({"type": "compare", "id": "x", "params": []}, "params 必须是对象"),
        ({"type": "compare", "id": "x", "params": {"items": {"key": "a"}}}, "params.items 必须是非空数组"),
        ({"type": "compare", "id": "x", "params": {"items": []}}, "params.items 必须是非空数组"),
        ({"type": "compare", "id": "x", "params": {"items": ["a"]}}, "第 1 项必须是对象"),
        ({"type": "compare", "id": "x", "params": {"items": [{}]}}, "缺少非空字符串字段「key」"),
        (
            {"type": "compare", "id": "x", "params": {"items": [{"key": "a", "op": "bogus"}]}},
            "第 1 项的 op 必须是",
        ),
        (
            {"type": "compare", "id": "x", "params": {"items": [{"key": "a"}], "mode": "fast"}},
            "params.mode 必须是 all/any",
        ),
    ],
)
def test_build_policy_rejects_invalid_structure(payload: Any, match: str) -> None:
    with pytest.raises(PolicyValidationError, match=match):
        build_policy(payload)


# ---------------------------------------------------------------------------
# 扩展节点：取反 / 直到成功 / 延时 / 随机选择 / 守卫
# ---------------------------------------------------------------------------


def test_inverter_flips_success_and_failure() -> None:
    executor = FakeExecutor({"a": [Status.SUCCESS, Status.FAILURE, Status.RUNNING]})
    root = Inverter("root", skill("a"))
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert engine.tick() is Status.SUCCESS
    assert engine.tick() is Status.RUNNING


def test_until_retries_until_success() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE, Status.FAILURE, Status.SUCCESS]})
    root = Until("root", skill("a"))
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a", "a"]


def test_until_gives_up_after_max_iterations() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE]})
    root = Until("root", skill("a"), max_iterations=2)
    engine = runner(root, executor)

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.FAILURE
    assert executor.names() == ["a", "a"]


def test_until_without_limit_keeps_running() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE, Status.FAILURE, Status.FAILURE]})
    root = Until("root", skill("a"), max_iterations=0)
    engine = runner(root, executor)

    for _ in range(3):
        assert engine.tick() is Status.RUNNING


def test_delay_waits_before_ticking_child() -> None:
    executor = FakeExecutor({"a": [Status.SUCCESS]})
    clock = FakeClock()
    child = skill("a")
    root = Delay("root", child, 1.0)
    engine = runner(root, executor, clock)

    assert engine.tick() is Status.RUNNING
    clock.advance(0.5)
    assert engine.tick() is Status.RUNNING
    assert executor.names() == []
    clock.advance(0.6)
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a"]
    # 子树结束后下一轮重新计时
    assert engine.tick() is Status.RUNNING


def test_random_selector_returns_first_non_failure_in_random_order() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING], "b": [Status.SUCCESS]})
    root = RandomSelector("root", [skill("a"), skill("b")], rng=random.Random(7))
    engine = runner(root, executor)

    result = engine.tick()
    assert result in (Status.SUCCESS, Status.RUNNING)
    done = [node for node in root.children if node.status is not None]
    assert len(done) == 1, "只能有一个分支被选中，其余要 halt 掉"


def test_random_selector_fails_when_every_branch_fails() -> None:
    executor = FakeExecutor({"a": [Status.FAILURE], "b": [Status.FAILURE]})
    root = RandomSelector("root", [skill("a"), skill("b")], rng=random.Random(3))
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE


def test_guard_runs_body_only_when_condition_holds() -> None:
    executor = FakeExecutor({"work": [Status.SUCCESS]})
    condition = Check("cond", lambda world: bool(world.blackboard.get("go")))
    root = Guard("root", [condition, skill("work")])
    engine = runner(root, executor)

    assert engine.tick() is Status.FAILURE
    assert executor.names() == []
    engine.blackboard["go"] = True
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["work"]


def test_guard_body_memory_keeps_running_child_and_condition_is_not_reticked() -> None:
    executor = FakeExecutor({"a": [Status.RUNNING, Status.SUCCESS], "b": [Status.SUCCESS]})
    condition = Check("cond", lambda world: bool(world.blackboard.get("go")))
    root = Guard("root", [condition, skill("a"), skill("b")])
    engine = runner(root, executor)
    engine.blackboard["go"] = True

    assert engine.tick() is Status.RUNNING
    assert engine.tick() is Status.SUCCESS
    assert executor.names() == ["a", "a", "b"]
    assert condition.ticks == 1, "执行体 RUNNING 期间不能重复判条件"


def test_build_policy_supports_extended_node_types() -> None:
    tree = build_policy(
        {
            "type": "guard",
            "id": "g",
            "children": [
                {"type": "compare", "id": "ready", "params": {"key": "ready"}},
                {
                    "type": "sequence",
                    "id": "body",
                    "children": [
                        {
                            "type": "random_selector",
                            "id": "pick",
                            "children": [
                                {
                                    "type": "until",
                                    "id": "u",
                                    "children": [{"type": "skill", "id": "k1", "params": {"action": {"type": "tap"}}}],
                                }
                            ],
                        },
                        {
                            "type": "delay",
                            "id": "d",
                            "params": {"seconds": 2.5},
                            "children": [
                                {
                                    "type": "inverter",
                                    "id": "inv",
                                    "children": [{"type": "skill", "id": "k2", "params": {"action": {"type": "key"}}}],
                                }
                            ],
                        },
                    ],
                },
            ],
        }
    )
    assert isinstance(tree, Guard)
    sequence = tree.children[1]
    assert isinstance(sequence, Sequence)
    assert isinstance(sequence.children[0], RandomSelector)
    assert isinstance(sequence.children[0].children[0], Until)
    assert isinstance(sequence.children[1], Delay)
    assert sequence.children[1].seconds == 2.5
    assert isinstance(sequence.children[1].child, Inverter)


def test_build_policy_defaults_for_extended_nodes() -> None:
    until = build_policy(
        {"type": "until", "id": "u", "children": [{"type": "skill", "id": "k", "params": {"action": {"a": 1}}}]}
    )
    delay = build_policy(
        {"type": "delay", "id": "d", "children": [{"type": "skill", "id": "k", "params": {"action": {"a": 1}}}]}
    )
    assert isinstance(until, Until) and until.max_iterations == 0
    assert isinstance(delay, Delay) and delay.seconds == 1.0


@pytest.mark.parametrize(
    ("payload", "match"),
    [
        (
            {
                "type": "guard",
                "id": "g",
                "children": [{"type": "compare", "id": "c", "params": {"key": "ready"}}],
            },
            "至少需要两个子节点",
        ),
        (
            {
                "type": "inverter",
                "id": "i",
                "children": [
                    {"type": "skill", "id": "a", "params": {"action": {"a": 1}}},
                    {"type": "skill", "id": "b", "params": {"action": {"a": 1}}},
                ],
            },
            "必须恰好有一个子节点",
        ),
        (
            {
                "type": "until",
                "id": "u",
                "params": {"max_iterations": -1},
                "children": [{"type": "skill", "id": "k", "params": {"action": {"a": 1}}}],
            },
            "非负整数",
        ),
        (
            {
                "type": "until",
                "id": "u",
                "params": {"max_iterations": 10001},
                "children": [{"type": "skill", "id": "k", "params": {"action": {"a": 1}}}],
            },
            "不能超过 10000",
        ),
        (
            {
                "type": "delay",
                "id": "d",
                "params": {"seconds": 0},
                "children": [{"type": "skill", "id": "k", "params": {"action": {"a": 1}}}],
            },
            "必须大于 0",
        ),
    ],
)
def test_build_policy_rejects_invalid_extended_nodes(payload: Any, match: str) -> None:
    with pytest.raises(PolicyValidationError, match=match):
        build_policy(payload)


def test_snapshot_includes_duration_and_error() -> None:
    root = Sequence("root", [skill("a")])
    engine = runner(root, FakeExecutor({"a": [Status.SUCCESS]}))
    engine.tick()

    snapshot = engine.snapshot()
    root_snapshot = snapshot["root"]
    assert isinstance(root_snapshot["ms"], float) and root_snapshot["ms"] >= 0
    assert isinstance(root_snapshot["totalMs"], float)
    assert root_snapshot["totalMs"] >= root_snapshot["ms"]
    leaf = root_snapshot["children"][0]
    assert "ms" in leaf and "totalMs" in leaf
    assert leaf["error"] is None


def test_node_error_is_recorded_and_cleared_on_success() -> None:
    class BoomExecutor:
        def run(self, action: dict[str, Any], world: World) -> Status:
            raise RuntimeError("动作炸了")

    node = Skill("x", {"name": "x"})
    world = World(executor=BoomExecutor())

    with pytest.raises(RuntimeError, match="动作炸了"):
        node.tick(world)
    assert node.error == "动作炸了"
    assert node.snapshot()["error"] == "动作炸了"

    world.executor = FakeExecutor({})
    assert node.tick(world) is Status.SUCCESS
    assert node.error is None
