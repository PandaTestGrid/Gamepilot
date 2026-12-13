"""工作流目录的磁盘布局：`workflow.json` 清单 + 按类型的内容文件。

一个工作流 = 一个目录：

    <工作区根>/<工作流名>/
    ├── workflow.json   ← **清单（所有类型都有，也是工作流身份）**
    │                     version / type / defaults / recognizers / variables
    ├── graph.json      ← **流程内容**：version / flow / nodes / edges
    ├── policy.json     ← **行为树内容**（策略树文档，见 `gamepilot.policy`）
    ├── jev.json        ← **Jev 内容**（积木自动化，见 `gamepilot.jev.store`）
    └── templates/      ← 识别器模板图（所有类型共用）

为什么这么拆：

- `graph.json` 以前既是"流程"又是"整个工作流的清单"（识别器、默认值、变量都塞在
  里面），于是行为树 / Jev 工作流也必然带一份 graph.json。现在清单独立成 `workflow.json`，
  `graph.json` 只在真有流程（`flow.steps`）或老状态图（`nodes` / `edges`）时才存在。
- 类型 `type` 只写在清单里：`flow` = 流程、`policy` = 行为树、`jev` = Jev 自动。
- **每个工作流新建时就写一份类型内容文件**（流程 `graph.json`、行为树 `policy.json`、
  Jev `jev.json`），这样目录本身就能看出类型；行为树 / Jev 还没内容时写 `{}` 占位，
  各自 store 把空对象当"没有内容"（不伪造文档）。
- 老工作流只有 graph.json：加载时自动拆成 `workflow.json` + 必要时保留 `graph.json`
  （老文件里只有清单字段、没有流程/旧节点时，graph.json 会被删掉）。
- 写盘都是「同目录临时文件 + os.replace」；先写清单、再写内容文件 —— 中途崩溃也不会
  留下读不回来的工作流（清单先落盘，内容还缺的话最多是"空流程"）。

本模块只做**文件布局与 JSON 读写**，不认识 Graph 对象（Graph 的拆/合并逻辑在
`core/graph.py`），避免循环 import。
"""

from __future__ import annotations

import contextlib
import json
import logging
import os
import tempfile
import threading
from typing import Any

from .jev.store import JEV_FILE
from .policy.policy import POLICY_FILE

logger = logging.getLogger(__name__)

#: 工作流清单文件名（= 工作流身份：列表/切换都认它）
MANIFEST_FILE = "workflow.json"
#: 清单格式版本（与老 graph.json 的 version 1 区分）
MANIFEST_VERSION = 2
#: 流程内容文件名；老数据也用它
GRAPH_FILE = "graph.json"
#: 内容文件格式版本
CONTENT_VERSION = 1

#: 工作流内容文件（按类型）：流程用 graph.json，行为树用 policy.json，Jev 用 jev.json
CONTENT_FILE_BY_TYPE: dict[str, str] = {
    "flow": GRAPH_FILE,
    "policy": POLICY_FILE,
    "jev": JEV_FILE,
}

#: 工作流类型：`policy` = 行为树、`jev` = Jev 自动、`flow` = 流程（步骤链）
WORKFLOW_TYPES: tuple[str, ...] = ("policy", "jev", "flow")
#: 给用户看的类型名（错误文案 / 文档里用；内部值不变）
WORKFLOW_TYPE_LABELS: dict[str, str] = {"flow": "流程", "policy": "行为树", "jev": "Jev"}
#: 没有指定类型时的默认值（新建工作流 = 流程）
DEFAULT_WORKFLOW_TYPE = "flow"

#: 同一进程内的写串行化（清单 + 内容要成对写；读走原子替换后的完整文件）
WRITE_LOCK = threading.RLock()


def manifest_path(root: str) -> str:
    """工作流目录下 `workflow.json` 的路径（空 root 给空串，不伪造路径）。"""
    return os.path.join(root, MANIFEST_FILE) if root else ""


def graph_path(root: str) -> str:
    """工作流目录下 `graph.json` 的路径（空 root 给空串）。"""
    return os.path.join(root, GRAPH_FILE) if root else ""


def content_path(root: str, workflow_type: str) -> str:
    """某个类型的内容文件路径（流程 graph.json / 行为树 policy.json / Jev jev.json）。"""
    name = CONTENT_FILE_BY_TYPE.get(workflow_type)
    if name is None:
        raise ValueError(f"未知的工作流类型：{workflow_type}")
    return os.path.join(root, name) if root else ""


def validate_workflow_type(value: str) -> str:
    """校验工作流类型，合法时原样返回；非法时抛中文 ValueError（可直接给用户看）。"""
    if value not in WORKFLOW_TYPES:
        raise ValueError(f"未知的工作流类型：{value}（可选 {' / '.join(WORKFLOW_TYPES)}）")
    return value


def read_json(path: str) -> dict[str, Any] | None:
    """读一个 JSON 对象；文件不存在返回 `None`，坏 JSON / 不是对象时抛 `ValueError`。"""
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            raw = json.load(handle)
    except OSError as error:
        raise ValueError(f"读不出来（{path}）：{error}") from error
    if not isinstance(raw, dict):
        raise ValueError(f"格式不对（{path}）：顶层必须是对象")
    return raw


def write_json_atomic(path: str, payload: dict[str, Any]) -> None:
    """原子写一个 JSON 文件（同目录临时文件 + `os.replace`），中途崩溃不会留半截文件。"""
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    with WRITE_LOCK:
        descriptor, temporary = tempfile.mkstemp(dir=directory, suffix=".tmp")
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False, indent=2)
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)


def has_workflow(root: str) -> bool:
    """目录是不是一个工作流：有清单，或者是只有老 `graph.json` 的旧布局。

    老布局（没有 workflow.json）仍然算工作流 —— 它会在**加载时**被迁移成新布局；
    这样升级后第一次打开老工作区不会"全部消失"。
    """
    if not root or not os.path.isdir(root):
        return False
    return os.path.isfile(manifest_path(root)) or os.path.isfile(graph_path(root))


def load_manifest(root: str) -> dict[str, Any] | None:
    """读工作流清单；没有清单（老数据 / 空目录）返回 `None`。"""
    if not root:
        return None
    raw = read_json(manifest_path(root))
    if raw is None:
        return None
    if "type" not in raw:
        raise ValueError(f"清单缺 type（{manifest_path(root)}）")
    return raw


def read_type(root: str) -> str:
    """只读地取工作流类型（供列表用，不触发迁移）：

    - 新布局：清单里的 `type`（非法就按文件推断）；
    - 老布局：`graph.json` 的 `defaults.workflow_type`（我们上一版临时放在这里的），
      没有就按同目录有没有 policy.json / jev.json 推断，都没有算流程。
    """
    try:
        raw = load_manifest(root)
    except ValueError:
        raw = None
    if raw is not None:
        declared = raw.get("type")
        if isinstance(declared, str) and declared in WORKFLOW_TYPES:
            return declared
        return infer_type(root)
    try:
        legacy = read_json(graph_path(root)) or {}
    except ValueError:
        legacy = {}
    defaults = legacy.get("defaults")
    if isinstance(defaults, dict):
        declared = defaults.get("workflow_type")
        if isinstance(declared, str) and declared in WORKFLOW_TYPES:
            return declared
    return infer_type(root, legacy)


def infer_type(root: str, legacy: dict[str, Any] | None = None) -> str:
    """推断老数据的工作流类型（没有显式 type 时用）。

    **内容优先**：`graph.json` 里有真实步骤链（或老状态图的 nodes/edges）→ 流程。
    只看同目录有没有 policy.json / jev.json 是不够的：工作流可以在流程画布之外
    还留着策略 / Jev 文档（历史实验、多文档工作流），那时候它仍然是流程工作流。
    没有真实流程内容时，才按 policy.json / jev.json 的存在推断。
    """
    if isinstance(legacy, dict):
        if legacy.get("nodes") or legacy.get("edges"):
            return "flow"
        flow = legacy.get("flow")
        if isinstance(flow, dict) and not _trivial_flow(flow):
            return "flow"
    if os.path.isfile(os.path.join(root, POLICY_FILE)):
        return "policy"
    if os.path.isfile(os.path.join(root, JEV_FILE)):
        return "jev"
    return DEFAULT_WORKFLOW_TYPE


def content_has_real_data(content: dict[str, Any] | None) -> bool:
    """内容文件里有没有真实数据：真步骤链，或老状态图的 nodes / edges。"""
    if not content:
        return False
    if content.get("nodes") or content.get("edges"):
        return True
    flow = content.get("flow")
    return isinstance(flow, dict) and not _trivial_flow(flow)


def split_manifest(
    graph_defaults: dict[str, Any], specs: dict[str, Any], variables: dict[str, Any], workflow_type: str
) -> dict[str, Any]:
    """把内存里的图拆成清单 JSON。

    `defaults` 里去掉了上一版临时放在里面的 `workflow_type`（类型只写在清单的 `type`）。
    """
    defaults = {key: value for key, value in graph_defaults.items() if key != "workflow_type"}
    return {
        "version": MANIFEST_VERSION,
        "type": validate_workflow_type(workflow_type),
        "defaults": defaults,
        "recognizers": {label: dict(spec) for label, spec in specs.items()},
        "variables": {name: var for name, var in variables.items()},
    }


def split_content(
    nodes: list[dict[str, Any]], edges: list[dict[str, Any]], flow: dict[str, Any] | None
) -> dict[str, Any]:
    """把内存里的图拆成内容 JSON（只包含流程 / 老状态图的节点与边）。"""
    content: dict[str, Any] = {"version": CONTENT_VERSION}
    if nodes:
        content["nodes"] = nodes
    if edges:
        content["edges"] = edges
    if flow is not None:
        content["flow"] = flow
    return content


def content_is_empty(content: dict[str, Any]) -> bool:
    """内容文件是否没有实际内容（只有 version）。空内容不落盘，行为树 / Jev 目录里就不会有 graph.json。"""
    return not content.get("nodes") and not content.get("edges") and content.get("flow") is None


def merge(manifest: dict[str, Any], content: dict[str, Any]) -> dict[str, Any]:
    """清单 + 内容 → 内存里那份合并文档（与 `graph.get` 返回的形状一致）。"""
    merged: dict[str, Any] = {
        "version": CONTENT_VERSION,
        "type": manifest.get("type", DEFAULT_WORKFLOW_TYPE),
        "defaults": dict(manifest.get("defaults") or {}),
        "recognizers": dict(manifest.get("recognizers") or {}),
        "variables": dict(manifest.get("variables") or {}),
    }
    for key in ("nodes", "edges", "flow"):
        if key in content:
            merged[key] = content[key]
    return merged


def _trivial_flow(flow: object) -> bool:
    """这份 flow 是不是"空工作流自动塞的触发块"（没有任何用户步骤）。

    前端旧行为会给缺少 flow 的图补 `{id: trigger, type: manual}`（更老的是 schedule），
    这类只有一个触发块、没有实际步骤的 flow 不算内容 —— 行为树 / Jev 工作流里出现它，
    说明是自动补的（或老版本残留），可以安全忽略。
    """
    if not isinstance(flow, dict):
        return True
    steps = flow.get("steps")
    if not isinstance(steps, list):
        return True
    if len(steps) == 0:
        # 空步骤链 = 还没加过任何步骤，不算"流程内容"（否则会被当成真实流程，
        # 导致 Jev / 行为树工作流被误判成流程、目录里同时留下 graph.json）。
        return True
    if len(steps) != 1:
        return False
    step = steps[0]
    return (
        isinstance(step, dict)
        and step.get("id") == "trigger"
        and step.get("type") in ("manual", "schedule", "interval")
    )


def content_is_trivial_default_flow(content: dict[str, Any] | None) -> bool:
    """内容文件里只有"自动补的触发块"、没有真实流程/旧状态图数据。"""
    if not content:
        return True
    if content.get("nodes") or content.get("edges"):
        return False
    return _trivial_flow(content.get("flow"))


#: "文件不存在 / 读不出来"的哨兵（和"读到空文档"区分：坏数据按有内容处理，不能悄悄跳过）
_MISSING = object()


def _read_optional_document(path: str) -> object:
    """读一个可能不存在的 JSON 文档；不存在/读不出来都返回 `_MISSING`。"""
    if not os.path.isfile(path):
        return _MISSING
    try:
        return read_json(path)
    except ValueError:
        return _MISSING


def is_empty_jev_document(payload: object) -> bool:
    """Jev 文档算不算"空"：没目标、没动作、没识别器。

    默认问题只是界面给的空模板（`要做什么？/ 选项 1 / 选项 2`），不构成用户数据；
    真正配置过的自动化至少会有 goal 或 actions。
    """
    if not isinstance(payload, dict):
        return False
    return not str(payload.get("goal") or "").strip() and not payload.get("actions") and not payload.get("recognizers")


def empty_foreign_documents(root: str, workflow_type: str) -> list[str]:
    """工作流目录里"不是当前类型、而且内容是空的"额外文档文件名。

    老版本的 Jev / 策略编辑器对**所有工作流**开放，会在流程工作流目录里写下一份
    `jev.json` / `policy.json`（旧前端 bug）；后来类型纠正回 flow 时只清掉了 graph.json
    这一侧，另一侧的残留就留在了目录里。这些空残留不是用户数据：加载/导出时统一跳过
    （`remove_empty_foreign_documents` 会真正删掉）。**有真实内容的不动**，避免丢数据。
    """
    documents: list[str] = []
    if workflow_type != "flow":
        graph_document = _read_optional_document(graph_path(root))
        if isinstance(graph_document, dict) and content_is_trivial_default_flow(graph_document):
            documents.append(GRAPH_FILE)
    if workflow_type != "policy":
        policy_document = _read_optional_document(os.path.join(root, POLICY_FILE))
        if isinstance(policy_document, dict) and policy_document == {}:
            documents.append(POLICY_FILE)
    if workflow_type != "jev":
        jev_document = _read_optional_document(os.path.join(root, JEV_FILE))
        if is_empty_jev_document(jev_document):
            documents.append(JEV_FILE)
    return documents


def remove_empty_foreign_documents(root: str, workflow_type: str) -> list[str]:
    """删掉空的混类型残留文档（加载时顺手清理），返回被删掉的文件名。

    只删"空文档"（口径见 `empty_foreign_documents`）：`{}` 占位、没有 goal/actions 的
    默认 Jev 配置、只有自动触发块的 graph.json。删不掉（被占用 / 只读）就跳过，
    下次加载再试 —— 不能因为清理失败阻塞读取。
    """
    removed: list[str] = []
    for name in empty_foreign_documents(root, workflow_type):
        path = os.path.join(root, name)
        try:
            os.unlink(path)
        except OSError:
            continue
        removed.append(name)
    if removed:
        logger.info("清理混类型工作流目录里的空文档（%s）：%s", root, " / ".join(removed))
    return removed


def build_legacy_manifest(root: str, legacy: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """老 `graph.json`（清单 + 内容混在一起）→ (清单, 内容)。

    - 显式的 `defaults.workflow_type` 优先（上一版临时放在这里），否则按文件推断；
    - `policy` / `jev` 类型里那份"自动补的触发块"不算用户内容，直接丢掉；
    - 节点 / 边 / 其它流程步骤原样保留在内容里。
    """
    defaults = dict(legacy.get("defaults") or {})
    declared = defaults.pop("workflow_type", None)
    workflow_type = declared if isinstance(declared, str) and declared in WORKFLOW_TYPES else infer_type(root, legacy)
    manifest = {
        "version": MANIFEST_VERSION,
        "type": workflow_type,
        "defaults": defaults,
        "recognizers": dict(legacy.get("recognizers") or {}),
        "variables": dict(legacy.get("variables") or {}),
    }
    content: dict[str, Any] = {"version": CONTENT_VERSION}
    nodes = legacy.get("nodes")
    edges = legacy.get("edges")
    flow = legacy.get("flow")
    if isinstance(nodes, list) and nodes:
        content["nodes"] = nodes
    if isinstance(edges, list) and edges:
        content["edges"] = edges
    if isinstance(flow, dict) and (workflow_type == "flow" or not _trivial_flow(flow)):
        content["flow"] = flow
    return manifest, content


def migrate_legacy(root: str, manifest: dict[str, Any], content: dict[str, Any]) -> None:
    """把老布局落成新布局：先写清单，再写/删 `graph.json`。

    失败只记日志、不抛：读工作流不能因为"迁移写盘失败"而整个读不出来
    （内存里已经拿到了完整的图，最坏是下次再迁一次）。

    迁移后把**文件/目录的 mtime 恢复成迁移前的值**：否则升级后所有老工作流
    在面板上都会显示「刚刚」，把"最近改过哪份"的信息毁掉。
    """
    try:
        stamp = max(_mtime(manifest_path(root)), _mtime(graph_path(root)), _mtime(root))
        write_json_atomic(manifest_path(root), manifest)
        if content_is_empty(content):
            graph_file = graph_path(root)
            if os.path.isfile(graph_file):
                with WRITE_LOCK:
                    os.unlink(graph_file)
        else:
            write_json_atomic(graph_path(root), content)
        if stamp > 0:
            for path in (manifest_path(root), graph_path(root), root):
                if os.path.exists(path):
                    with contextlib.suppress(OSError):
                        os.utime(path, (stamp, stamp))
    except OSError as error:  # pragma: no cover - 磁盘满 / 只读目录
        logger.warning("工作流布局迁移失败（%s）：%s", root, error)


def _mtime(path: str) -> float:
    try:
        return os.path.getmtime(path)
    except OSError:
        return 0.0


def write_manifest(root: str, manifest: dict[str, Any]) -> None:
    """写清单（`workflow.json`）。"""
    write_json_atomic(manifest_path(root), manifest)


def write_content(root: str, content: dict[str, Any]) -> None:
    """写内容文件；空内容时删掉 `graph.json`（行为树 / Jev 目录里不应该有它）。"""
    graph_file = graph_path(root)
    if content_is_empty(content):
        if os.path.isfile(graph_file):
            with WRITE_LOCK:
                os.unlink(graph_file)
        return
    write_json_atomic(graph_file, content)


def remove_content_file(root: str) -> None:
    """删掉工作流目录里的内容文件（`graph.json`），没有就忽略。"""
    graph_file = graph_path(root)
    if os.path.isfile(graph_file):
        with WRITE_LOCK:
            os.unlink(graph_file)


def ensure_type_marker(root: str) -> None:
    """老工作流补类型占位文件：行为树 / Jev 缺内容文件时补一份 `{}`。

    新建工作流已经会写；这里只给升级前建的老目录补，让**目录本身**一眼能看出类型
    （有 `graph.json` = 流程，有 `policy.json` = 行为树，有 `jev.json` = Jev）。
    只补空占位，不覆盖任何已有内容；读不出清单 / 目录不存在时什么都不做。
    """
    if not root or not os.path.isdir(root):
        return
    try:
        workflow_type = read_type(root)
    except OSError:
        return
    if workflow_type not in ("policy", "jev"):
        return
    target = content_path(root, workflow_type)
    if os.path.isfile(target) or os.path.isfile(graph_path(root)):
        return
    # 补占位失败不影响使用（下次打开还会再试）
    with contextlib.suppress(OSError):
        write_json_atomic(target, {})


def existing_files(root: str) -> list[str]:
    """工作流目录里实际存在的身份/内容文件（报错文案用：告诉用户到底哪几个文件）。"""
    if not root:
        return []
    candidates = [manifest_path(root), graph_path(root)]
    candidates.extend(os.path.join(root, name) for name in (POLICY_FILE, JEV_FILE))
    existing = [path for path in candidates if os.path.isfile(path)]
    return existing or [manifest_path(root)]


def existing_type(root: str) -> str | None:
    """已有清单里的类型（没有清单返回 None）。"""
    try:
        raw = load_manifest(root)
    except ValueError:
        return None
    if raw is None:
        return None
    declared = raw.get("type")
    return declared if isinstance(declared, str) and declared in WORKFLOW_TYPES else None


__all__ = [
    "CONTENT_FILE_BY_TYPE",
    "CONTENT_VERSION",
    "DEFAULT_WORKFLOW_TYPE",
    "GRAPH_FILE",
    "MANIFEST_FILE",
    "MANIFEST_VERSION",
    "WORKFLOW_TYPES",
    "WORKFLOW_TYPE_LABELS",
    "WRITE_LOCK",
    "build_legacy_manifest",
    "content_has_real_data",
    "content_is_empty",
    "content_is_trivial_default_flow",
    "content_path",
    "empty_foreign_documents",
    "ensure_type_marker",
    "existing_files",
    "existing_type",
    "graph_path",
    "has_workflow",
    "infer_type",
    "is_empty_jev_document",
    "load_manifest",
    "manifest_path",
    "merge",
    "migrate_legacy",
    "read_json",
    "read_type",
    "remove_content_file",
    "remove_empty_foreign_documents",
    "split_content",
    "split_manifest",
    "validate_workflow_type",
    "write_content",
    "write_json_atomic",
    "write_manifest",
]
