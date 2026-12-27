"""契约一致性：同一份接口有 5 份手抄副本，这条测试是唯一守着它们的东西。

都踩过（2026-10-19 那轮审计）：
  - `record.ocr` 加了 RPC 却没人写进 `docs/rpc.md`；
  - `double_click` 引擎支持、前端白名单没有 → 用户动作被静默改写成单击；
  - `graph.edge.add` 等 4 个 legacy 方法前端删了封装、引擎还留着。

这里断言四个集合的关系，改接口时忘了同步会立刻红：
  1. `protocol.py` 的 `METHOD_*` 常量 == `rpc/` 里实际注册的 handler（两个方向）；
  2. `docs/rpc.md` 提到每一个方法（`METHOD_*` 全集 ⊆ 文档里出现的反引号名字）；
  3. 前端 `apps/desktop/src/lib/rpc.ts` 里 `rpc('x')` 的每个 `x` 都在引擎方法表里；
  4. 步骤类型 `flow_model.STEP_KINDS` == 前端 `flow-step-meta.ts` 的 `FLOW_STEP_TYPES`。

解析用 `ast`（Python）与正则（TS / markdown），**不 import 也不起引擎**：测试要能在只装了引擎依赖的
环境里跑，所以前端文件不存在时跳过对应断言，而不是失败。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
ENGINE_PKG = REPO_ROOT / "engine" / "src" / "gamepilot"
RPC_DOC = REPO_ROOT / "docs" / "rpc.md"
FRONTEND_RPC = REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "rpc.ts"
# 2026-10-26 起 `lib/rpc.ts` 只是 barrel，实现在 `lib/rpc/*.ts`；两处都要扫。
FRONTEND_RPC_DIR = REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "rpc"
FRONTEND_REQUIRED = REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "engine-methods.ts"
FRONTEND_TYPES = REPO_ROOT / "apps" / "desktop" / "src" / "types.ts"
# 流程纯逻辑 2026-10-26 起在 `lib/flow/`，`features/graph/flow/` 只剩 `export *` 门面：
# 先找新址，找不到再退回旧址（兼容只 checkout 了部分目录的情况）。
FRONTEND_FLOW_DIRS = (
    REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "flow",
    REPO_ROOT / "apps" / "desktop" / "src" / "features" / "graph" / "flow",
)


def _frontend_flow_file(name: str) -> Path | None:
    for folder in FRONTEND_FLOW_DIRS:
        path = folder / name
        if path.exists():
            return path
    return None


def _constants(prefix: str) -> dict[str, str]:
    """`protocol.py` 里 `prefix` 开头的常量名 → 字符串值。"""
    tree = ast.parse((ENGINE_PKG / "protocol.py").read_text(encoding="utf-8"))
    consts: dict[str, str] = {}
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or not target.id.startswith(prefix):
            continue
        if isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            consts[target.id] = node.value.value
    return consts


def _protocol_constants() -> dict[str, str]:
    """`protocol.py` 里的 `METHOD_*` → 字符串。"""
    return _constants("METHOD_")


def _notification_constants() -> dict[str, str]:
    """`protocol.py` 里的 `NOTIFY_*` → 字符串。"""
    return _constants("NOTIFY_")


def _registered_methods() -> dict[str, str]:
    """扫 `rpc/*.py` 里 `@server.method(...)` 的实参，解析成字符串。"""
    consts = _protocol_constants()
    names: dict[str, str] = {}
    for path in sorted((ENGINE_PKG / "rpc").glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for decorator in node.decorator_list:
                if not (
                    isinstance(decorator, ast.Call)
                    and isinstance(decorator.func, ast.Attribute)
                    and decorator.func.attr == "method"
                    and decorator.args
                ):
                    continue
                arg = decorator.args[0]
                if isinstance(arg, ast.Name):
                    value = consts.get(arg.id)
                    if value is None:
                        pytest.fail(f"{path.name} 注册了 {arg.id}，但它不是 protocol.py 里的 METHOD_* 常量")
                elif isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    value = arg.value
                else:
                    continue
                names[value] = f"{path.name}:{node.name}"
    return names


def test_protocol_constants_match_registered_handlers() -> None:
    declared = _protocol_constants()
    registered = _registered_methods()

    assert set(declared.values()) == set(registered), (
        "protocol.py 与 rpc/ 注册的 handler 不一致：\n"
        f"  只在 protocol.py：{sorted(set(declared.values()) - set(registered))}\n"
        f"  只在注册处：{sorted(set(registered) - set(declared.values()))}"
    )


def test_protocol_constant_values_are_unique() -> None:
    declared = _protocol_constants()
    seen: dict[str, str] = {}
    for name, value in declared.items():
        assert value not in seen, f"{name} 与 {seen[value]} 都是 {value!r}"
        seen[value] = name


@pytest.mark.skipif(not RPC_DOC.exists(), reason="没有 docs/rpc.md（可能只 checkout 了 engine/）")
def test_rpc_doc_documents_every_method() -> None:
    doc = RPC_DOC.read_text(encoding="utf-8")
    input_doc = RPC_DOC.with_name("rpc-input.md")
    if input_doc.exists():
        doc += "\n" + input_doc.read_text(encoding="utf-8")
    # 方法名一律写成反引号包起来的 `domain.action`
    # 支持 live.video.tool_result 这类已经注册的下划线方法名。
    documented = set(re.findall(r"`([a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9_.]*)`", doc))
    declared = set(_protocol_constants().values())
    missing = sorted(declared - documented)
    assert not missing, "docs/rpc.md 没写这几个方法（新增 RPC 必须同步文档）：\n  " + "\n  ".join(missing)


def test_rpc_doc_documents_every_notification() -> None:
    if not RPC_DOC.exists():
        pytest.skip("没有 docs/rpc.md")
    documented = set(re.findall(r"`([a-z][a-z0-9]*\.[a-z][a-z0-9.]*)`", RPC_DOC.read_text(encoding="utf-8")))
    missing = sorted(set(_notification_constants().values()) - documented)
    assert not missing, "docs/rpc.md 的「通知表」没写这几个通知（新增 notify 必须同步文档）：\n  " + "\n  ".join(
        missing
    )


def _frontend_rpc_sources() -> list[Path]:
    """前端 RPC 调用的源码：barrel `rpc.ts` + 按域拆分的 `lib/rpc/*.ts`。"""
    sources = [FRONTEND_RPC] if FRONTEND_RPC.exists() else []
    if FRONTEND_RPC_DIR.is_dir():
        sources.extend(sorted(FRONTEND_RPC_DIR.glob("*.ts")))
    return sources


@pytest.mark.skipif(not (FRONTEND_RPC.exists() or FRONTEND_RPC_DIR.is_dir()), reason="没有前端源码")
def test_frontend_rpc_calls_exist_in_protocol() -> None:
    called: set[str] = set()
    for path in _frontend_rpc_sources():
        called.update(re.findall(r"rpc(?:<[^>]*>)?\(\s*'([a-zA-Z][\w.]*)'", path.read_text(encoding="utf-8")))
    declared = set(_protocol_constants().values())
    unknown = sorted(called - declared)
    assert not unknown, "前端调了引擎没有的方法（拼错，或引擎侧还没注册）：\n  " + "\n  ".join(unknown)
    assert called, "没扫到任何 rpc('x') 调用：解析规则可能过期了"


def _step_kinds() -> tuple[str, ...]:
    from gamepilot.core.flow.flow_model import STEP_KINDS

    return tuple(STEP_KINDS)


def test_step_kinds_match_frontend_catalog() -> None:
    path = _frontend_flow_file("flow-step-meta.ts")
    if path is None:
        pytest.skip("没有前端源码")
    source = path.read_text(encoding="utf-8")
    match = re.search(r"FLOW_STEP_TYPES\s*=\s*\[(.*?)\]\s*as const", source, re.S)
    assert match, f"{path} 里找不到 FLOW_STEP_TYPES"
    frontend = tuple(re.findall(r"'([a-z_]+)'", match.group(1)))
    assert frontend == _step_kinds(), (
        "步骤类型两边不一致（引擎 STEP_KINDS ↔ 前端 FLOW_STEP_TYPES）：\n"
        f"  引擎独有：{sorted(set(_step_kinds()) - set(frontend))}\n"
        f"  前端独有：{sorted(set(frontend) - set(_step_kinds()))}"
    )


@pytest.mark.skipif(not FRONTEND_REQUIRED.exists(), reason="没有前端源码")
def test_required_engine_methods_exist() -> None:
    """`engine-methods.ts` 是握手时的兼容清单：写错一个就等于"永远提示引擎太旧"或永不提示。"""
    source = FRONTEND_REQUIRED.read_text(encoding="utf-8")
    match = re.search(r"REQUIRED_ENGINE_METHODS[^=]*=\s*\[(.*?)\];", source, re.S)
    assert match, "engine-methods.ts 里找不到 REQUIRED_ENGINE_METHODS"
    required = set(re.findall(r"'([a-z][\w.]*)'", match.group(1)))
    unknown = sorted(required - set(_protocol_constants().values()))
    assert not unknown, "握手清单里写了引擎没有的方法：\n  " + "\n  ".join(unknown)


# --------------------------------------------------------------------------- #
# 下面三组常量此前**没有**守卫，并且已经真的漂移过一次（引擎发 `transition_retry`，
# 前端 `TraceEventType` 里没有，事件栏也没有对应色调）。只做只读断言，不上代码生成：
# 生成会把 `rpc.ts` 的类型化封装与 `docs/rpc.md` 的手写语义一起冲掉。
# --------------------------------------------------------------------------- #


def _ts_union(path: Path, name: str) -> set[str]:
    """从 TS 文件里取 `type X = 'a' | 'b' | ...;` 的字符串字面量集合。"""
    source = path.read_text(encoding="utf-8")
    match = re.search(rf"type\s+{name}\s*=(.*?);", source, re.S)
    assert match, f"{path.name} 里找不到 type {name}"
    return set(re.findall(r"'([a-z_]+)'", match.group(1)))


def _engine_emitted_events() -> set[str]:
    """扫引擎 `_emit("x")` 的字面量事件名（f-string 拼出来的不在此列，不追求全覆盖）。"""
    pattern = re.compile(r'_emit\(\s*"([a-z_]+)"')
    events: set[str] = set()
    for folder in ("core", "sessions"):
        for path in sorted((ENGINE_PKG / folder).glob("*.py")):
            events.update(pattern.findall(path.read_text(encoding="utf-8")))
    return events


@pytest.mark.skipif(not FRONTEND_TYPES.exists(), reason="没有前端源码")
def test_engine_emitted_events_declared_in_frontend() -> None:
    """引擎发的事件必须在前端 `TraceEventType` 联合里，否则事件栏会静默丢语义色/类型。"""
    emitted = _engine_emitted_events()
    assert emitted, '没扫到任何 _emit("...") 事件名（解析规则可能过期）'
    declared = _ts_union(FRONTEND_TYPES, "TraceEventType")
    missing = sorted(emitted - declared)
    assert not missing, (
        "引擎会发、但前端 TraceEventType 没声明的事件：\n  "
        + "\n  ".join(missing)
        + "\n（新增事件：引擎 protocol/事件表 + types.ts + EventFeed 色调 三处同步）"
    )


@pytest.mark.skipif(not FRONTEND_TYPES.exists(), reason="没有前端源码")
def test_action_types_subset_of_frontend_union() -> None:
    """引擎 `ACTION_TYPES` ⊆ 前端动作联合（前端多出的 `set`/`call` 是 v4 流程语义，允许）。"""
    from gamepilot.core.actions import ACTION_TYPES

    # types.ts 里有多处 `readonly type:`（识别器/动作/…），用 `double_click` 锚定动作那一行
    line = next(
        (
            text
            for text in FRONTEND_TYPES.read_text(encoding="utf-8").splitlines()
            if "readonly type:" in text and "double_click" in text
        ),
        None,
    )
    assert line, "types.ts 里找不到动作联合（`readonly type: ... 'double_click'`）"
    frontend = set(re.findall(r"'([a-z_]+)'", line))
    missing = sorted(set(ACTION_TYPES) - frontend)
    assert not missing, "引擎支持、但前端动作联合没声明的类型（会被静默改写成别的动作）：\n  " + "\n  ".join(missing)


def test_selection_strategies_match_frontend() -> None:
    """识别器多目标策略 id 必须与前端下拉一致（id 不同步 = 用户选的策略静默失效）。"""
    path = _frontend_flow_file("flow-selection.ts")
    if path is None:
        pytest.skip("没有前端源码")
    tree = ast.parse((ENGINE_PKG / "core" / "selection.py").read_text(encoding="utf-8"))
    engine: set[str] | None = None
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name) or target.id != "SELECTION_STRATEGIES":
            continue
        assert isinstance(node.value, ast.Tuple), "SELECTION_STRATEGIES 应是 tuple 字面量"
        engine = {
            item.value for item in node.value.elts if isinstance(item, ast.Constant) and isinstance(item.value, str)
        }
    assert engine, "core/selection.py 里找不到 SELECTION_STRATEGIES 字面量"
    frontend = _ts_union(path, "SelectionStrategy")
    assert frontend == engine, (
        f"多目标策略两边不一致：\n  引擎独有：{sorted(engine - frontend)}\n  前端独有：{sorted(frontend - engine)}"
    )
